PLATFORM ?= linux/amd64
TAG ?= $(shell git rev-parse --short HEAD)
REGISTRY ?= chaitin-registry.cn-hangzhou.cr.aliyuncs.com/monkeycode

ADMIN_IMAGE ?= $(REGISTRY)/monkeyai-admin:$(TAG)
BACKEND_IMAGE ?= $(REGISTRY)/monkeyai-backend:$(TAG)
PROXY_IMAGE ?= $(REGISTRY)/monkeyai-proxy:$(TAG)
NGINX_IMAGE ?= $(REGISTRY)/monkeyai-nginx:$(TAG)
MIGRATE_IMAGE ?= $(REGISTRY)/monkeyai-migrate:$(TAG)
NGINX_ACME_IMAGE ?= $(REGISTRY)/nginx-acme:1.31.9-acme0.4.1-r1
PRIVATE_ROOT ?= ../..
COMMIT ?= $(shell git -C $(PRIVATE_ROOT) rev-parse HEAD 2>/dev/null || echo unknown)
BACKEND_COMMIT ?= $(shell git rev-parse HEAD 2>/dev/null || echo unknown)
BUILD_TIME ?= $(shell date -u +%Y-%m-%dT%H:%M:%SZ)
MONKEYAI_PUBLIC_KEY_FILE ?=
MONKEYAI_AES_KEY_FILE ?=

.PHONY: image image-admin image-backend image-migrate image-nginx-acme push push-admin push-backend push-migrate push-nginx-acme images

LOCKED_COMPONENTS ?= true
image: image-admin image-backend image-migrate $(if $(filter true,$(LOCKED_COMPONENTS)),image-nginx image-proxy)

image-admin:
	docker buildx build \
	  --build-context web-client=./web-client \
	  --platform $(PLATFORM) \
	  --tag $(ADMIN_IMAGE) \
	  --build-arg NGINX_ACME_IMAGE=$(NGINX_ACME_IMAGE) \
	  --load \
	  ./web
	@echo "Admin image: $(ADMIN_IMAGE)"

image-backend:
	@test -s "$(MONKEYAI_PUBLIC_KEY_FILE)" && test -s "$(MONKEYAI_AES_KEY_FILE)" || { echo "构建私有 Backend 需要 MONKEYAI_PUBLIC_KEY_FILE 和 MONKEYAI_AES_KEY_FILE" >&2; exit 1; }
	docker buildx build \
	  --platform $(PLATFORM) \
	  --file $(PRIVATE_ROOT)/monkeyai/Dockerfile \
	  --tag $(BACKEND_IMAGE) \
	  --build-arg VERSION=$(TAG) \
	  --build-arg COMMIT=$(COMMIT) \
	  --build-arg BACKEND_COMMIT=$(BACKEND_COMMIT) \
	  --build-arg BUILD_TIME=$(BUILD_TIME) \
	  --secret "id=monkeyai_public_key,src=$(MONKEYAI_PUBLIC_KEY_FILE)" \
	  --secret "id=monkeyai_aes_key,src=$(MONKEYAI_AES_KEY_FILE)" \
	  --load \
	  $(PRIVATE_ROOT)
	@echo "Backend image: $(BACKEND_IMAGE)"

image-migrate:
	docker buildx build \
	  --platform $(PLATFORM) \
	  --tag $(MIGRATE_IMAGE) \
	  --load \
	  ./backend/migrations
	@echo "Migrate image: $(MIGRATE_IMAGE)"

image-nginx-acme:
	docker buildx build \
	  --platform $(PLATFORM) \
	  --file ./web/Dockerfile.nginx-acme \
	  --tag $(NGINX_ACME_IMAGE) \
	  --load \
	  ./web
	@echo "Nginx ACME image: $(NGINX_ACME_IMAGE)"

push: push-admin push-backend push-migrate $(if $(filter true,$(LOCKED_COMPONENTS)),push-nginx push-proxy)

.PHONY: image-proxy push-proxy
image-proxy push-proxy:
	@test -s "$(MONKEYAI_PUBLIC_KEY_FILE)" && test -s "$(MONKEYAI_AES_KEY_FILE)" || { echo "构建任务代理需要 MONKEYAI_PUBLIC_KEY_FILE 和 MONKEYAI_AES_KEY_FILE" >&2; exit 1; }
	docker buildx build --platform $(PLATFORM) --tag $(PROXY_IMAGE) --file $(PRIVATE_ROOT)/monkeyai/Dockerfile.proxy \
	  --secret "id=monkeyai_public_key,src=$(MONKEYAI_PUBLIC_KEY_FILE)" \
	  --secret "id=monkeyai_aes_key,src=$(MONKEYAI_AES_KEY_FILE)" \
	  $(if $(filter push-proxy,$@),--push,--load) $(PRIVATE_ROOT)

.PHONY: image-nginx push-nginx
image-nginx push-nginx:
	docker buildx build --platform $(PLATFORM) --tag $(NGINX_IMAGE) --target ingress \
	  --build-arg NGINX_ACME_IMAGE=$(NGINX_ACME_IMAGE) $(if $(filter push-nginx,$@),--push,--load) ./web

push-admin:
	docker buildx build \
	  --build-context web-client=./web-client \
	  --platform $(PLATFORM) \
	  --tag $(ADMIN_IMAGE) \
	  --build-arg NGINX_ACME_IMAGE=$(NGINX_ACME_IMAGE) \
	  --push \
	  ./web
	@echo "Pushed: $(ADMIN_IMAGE)"

push-backend:
	@test -s "$(MONKEYAI_PUBLIC_KEY_FILE)" && test -s "$(MONKEYAI_AES_KEY_FILE)" || { echo "发布私有 Backend 需要 MONKEYAI_PUBLIC_KEY_FILE 和 MONKEYAI_AES_KEY_FILE" >&2; exit 1; }
	docker buildx build \
	  --platform $(PLATFORM) \
	  --file $(PRIVATE_ROOT)/monkeyai/Dockerfile \
	  --tag $(BACKEND_IMAGE) \
	  --build-arg VERSION=$(TAG) \
	  --build-arg COMMIT=$(COMMIT) \
	  --build-arg BACKEND_COMMIT=$(BACKEND_COMMIT) \
	  --build-arg BUILD_TIME=$(BUILD_TIME) \
	  --secret "id=monkeyai_public_key,src=$(MONKEYAI_PUBLIC_KEY_FILE)" \
	  --secret "id=monkeyai_aes_key,src=$(MONKEYAI_AES_KEY_FILE)" \
	  --push \
	  $(PRIVATE_ROOT)
	@echo "Pushed: $(BACKEND_IMAGE)"

push-migrate:
	docker buildx build \
	  --platform $(PLATFORM) \
	  --tag $(MIGRATE_IMAGE) \
	  --push \
	  ./backend/migrations
	@echo "Pushed: $(MIGRATE_IMAGE)"

push-nginx-acme:
	docker buildx build \
	  --platform $(PLATFORM) \
	  --file ./web/Dockerfile.nginx-acme \
	  --tag $(NGINX_ACME_IMAGE) \
	  --push \
	  ./web
	@echo "Pushed: $(NGINX_ACME_IMAGE)"

images:
	@echo "Admin: $(ADMIN_IMAGE)"
	@echo "Backend: $(BACKEND_IMAGE)"
	@echo "Migrate: $(MIGRATE_IMAGE)"
	@echo "Nginx ACME: $(NGINX_ACME_IMAGE)"
