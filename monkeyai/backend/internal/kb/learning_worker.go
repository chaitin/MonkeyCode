package kb

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/kb/sqlc"

	"github.com/jackc/pgx/v5"
)

const learningWorkerPollInterval = time.Second
const embeddingSyncInterval = 5 * time.Second

// Run consumes durable learning jobs until the application context is canceled.
// Admission is serialized in PostgreSQL so the configured limit spans instances.
func (s *Service) Run(ctx context.Context) {
	// Reconcile independently so a long embedding task cannot delay discovering
	// newly available models. Stop the reconciler before Run returns.
	syncCtx, cancelSync := context.WithCancel(ctx)
	cleanupDone := make(chan struct{})
	go func() { defer close(cleanupDone); s.runImportCleanup(syncCtx) }()
	defer func() { cancelSync(); <-cleanupDone }()
	syncDone := make(chan struct{})
	go func() {
		defer close(syncDone)
		s.runEmbeddingSync(syncCtx)
	}()
	defer func() { cancelSync(); <-syncDone }()

	var workers sync.WaitGroup
	for range 20 {
		workers.Add(1)
		go func() { defer workers.Done(); s.runLearningWorker(ctx) }()
	}
	workers.Wait()
}

func (s *Service) runLearningWorker(ctx context.Context) {
	ticker := time.NewTicker(learningWorkerPollInterval)
	defer ticker.Stop()
	for {
		if ctx.Err() != nil {
			return
		}
		worked, err := s.runLearningJob(ctx)
		if err != nil && ctx.Err() == nil {
			slog.ErrorContext(ctx, "知识库学习任务执行失败", "module", "kb", "operation", "run_learning_job", "error", err)
		}
		if worked {
			continue
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Service) runLearningJob(ctx context.Context) (worked bool, resultErr error) {
	tx, err := s.store.Pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx)
	admission := sqlc.New(tx)
	if err = admission.LockKnowledgeLearningAdmission(ctx); err != nil {
		return false, err
	}
	config, err := readConcurrency(ctx, admission)
	if err != nil {
		return false, err
	}
	active, err := admission.CountRunningKnowledgeJobs(ctx)
	if err != nil {
		return false, err
	}
	if active >= int64(config.Learning) {
		return false, nil
	}
	worker := s.workerID()
	job, err := admission.ClaimKbLearningJob(ctx, &worker)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if err = tx.Commit(ctx); err != nil {
		return false, err
	}
	queries := sqlc.New(s.store.Pool)
	// Cancellation changes business state before the execution goroutine exits.
	// Retain its lease as a concurrency slot until all work and heartbeat stop.
	defer func() {
		release, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		defer cancel()
		resultErr = errors.Join(resultErr, queries.ReleaseCanceledKnowledgeJob(release, sqlc.ReleaseCanceledKnowledgeJobParams{
			ID: job.ID, Attempts: job.Attempts, WorkerID: &worker,
		}))
	}()

	err = withLearningLease(ctx, 30*time.Second, func(run context.Context) error {
		return s.executeLearningJob(run, job)
	}, func(renew context.Context) error {
		count, err := queries.RenewKbLearningJob(renew, sqlc.RenewKbLearningJobParams{ID: job.ID, Attempts: job.Attempts, WorkerID: &worker})
		if err != nil {
			return err
		}
		if count != 1 {
			return errLearningJobCanceled
		}
		return nil
	})
	if errors.Is(err, errLearningJobCanceled) {
		return true, nil
	}
	if err != nil {
		message := err.Error()
		if len([]rune(message)) > 2000 {
			message = string([]rune(message)[:2000])
		}
		failErr := queries.FailKbLearningJob(ctx, sqlc.FailKbLearningJobParams{
			ID:           job.ID,
			Attempts:     job.Attempts,
			WorkerID:     &worker,
			ErrorMessage: &message,
		})
		return true, errors.Join(err, failErr)
	}
	return true, queries.FinishKbLearningJob(ctx, sqlc.FinishKbLearningJobParams{ID: job.ID, Attempts: job.Attempts, WorkerID: &worker})
}

func (s *Service) executeLearningJob(ctx context.Context, job sqlc.ClaimKbLearningJobRow) error {
	if err := s.syncEmbeddingModel(ctx, job.KbID); err != nil {
		return err
	}
	switch job.Operation {
	case OperationLearn, OperationRelearn, OperationRebuildParse:
		if job.DocumentID != nil {
			err := s.learnDocument(ctx, *job.DocumentID, job)
			if errors.Is(err, errDocumentChanged) {
				return nil
			}
			return err
		}
		documents, err := s.ListDocumentNodes(ctx, job.KbID)
		if err != nil {
			return err
		}
		for _, document := range documents {
			if document.String("node_type") == "folder" {
				continue
			}
			documentID := document.String("id")
			if err = s.learnDocument(ctx, documentID, job); err != nil {
				if errors.Is(err, errDocumentChanged) {
					continue
				}
				return err
			}
		}
		return nil
	case OperationRebuildLexical:
		return s.rebuildLexicalIndex(ctx, job)
	case OperationRebuildVector:
		if job.DocumentID != nil {
			err := s.rebuildDocumentVector(ctx, *job.DocumentID, job)
			if errors.Is(err, errDocumentChanged) {
				return nil
			}
			return err
		}
		return s.rebuildVectorForKB(ctx, job)
	case OperationRebuildModel:
		if job.DocumentID != nil {
			err := s.rebuildDocumentVector(ctx, *job.DocumentID, job)
			if errors.Is(err, errDocumentChanged) {
				return nil
			}
			return err
		}
		return s.rebuildVectorForKB(ctx, job)
	default:
		return errors.New("不支持的异步学习任务")
	}
}

func (s *Service) rebuildVectorForKB(ctx context.Context, job sqlc.ClaimKbLearningJobRow) error {
	item, err := s.Get(ctx, job.KbID)
	if err != nil {
		return err
	}
	modelID, dimension := learningJobTarget(job)
	if modelID == "" || dimension <= 0 {
		modelID = item.String("embedding_model_id")
		dimension = int(objectInt64(item["embedding_dimension"]))
	}
	if !embeddingReady(item) || !learningJobTargetMatches(item, modelID, dimension) {
		return nil
	}
	return s.rebuildVectorIndex(ctx, job, modelID, dimension)
}

func (s *Service) workerID() string {
	if s.worker == "" {
		return "kb-learning"
	}
	return s.worker
}

func (s *Service) runEmbeddingSync(ctx context.Context) {
	ticker := time.NewTicker(embeddingSyncInterval)
	defer ticker.Stop()
	for {
		if err := s.SyncEmbeddingModels(ctx); err != nil && ctx.Err() == nil {
			slog.ErrorContext(ctx, "知识库自动绑定向量模型失败", "module", "kb", "operation", "sync_embedding", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
