package schedule

import (
	"database/sql"
	"errors"
	"net/url"
	"os"
	"path/filepath"
)

const pendingWork = "SELECT EXISTS(SELECT 1 FROM plans WHERE deleted=0 AND enabled=1 AND next>0) OR EXISTS(SELECT 1 FROM runs WHERE status IN ('queued','running'))"

func (s *Store) HasWork() (bool, error) {
	var pending bool
	err := s.db.QueryRow(pendingWork).Scan(&pending)
	return pending, err
}

// Probe only; Open performs crash recovery and must never be used to inspect another live account.
func BackgroundNeeded(dir, owner string) (bool, error) {
	path := filepath.Join(dir, "schedules.sqlite")
	if _, err := os.Stat(path); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return false, nil
		}
		return false, err
	}
	path = filepath.ToSlash(path)
	if path[0] != '/' {
		path = "/" + path
	}
	u := url.URL{Scheme: "file", Path: path, RawQuery: "mode=ro"}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return false, err
	}
	defer db.Close()
	var match bool
	if err = db.QueryRow("SELECT EXISTS(SELECT 1 FROM identity WHERE owner=?)", owner).Scan(&match); err != nil || !match {
		return false, err
	}
	return (&Store{db}).HasWork()
}
