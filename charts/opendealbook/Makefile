# OpenDealbook Hybrid C / CUE chart.
#
# The workloads are authored in cue/ and generated into
# templates/workloads.yaml; never hand-edit that file. `make validate` runs the
# full gate: cue vet, drift check, helm lint, hole scan, render scan, and a
# rendered cue vet.

# The infra repo sources ci/scripts/lib/python.sh here; that path does not exist
# in the app repo, so pin the interpreter directly.
INFRA_PYTHON := python3

CUE  := cue
HELM := helm

CHART_DIR := $(CURDIR)
CUE_DIR   := $(CHART_DIR)/cue
WORKLOADS := $(CHART_DIR)/templates/workloads.yaml
RELEASE   := odb

.PHONY: all validate generate vet drift lint hole-scan render-scan rendered-vet

all: validate

## Regenerate templates/workloads.yaml from cue/.
generate:
	cd $(CUE_DIR) && $(CUE) export -e generated --out text > $(WORKLOADS)
	@echo "generate OK -> $(WORKLOADS)"

## Type-check the CUE (concrete).
vet:
	cd $(CUE_DIR) && $(CUE) vet -c ./...
	@echo "vet OK"

## Fail if the committed workloads.yaml differs from a fresh generation.
drift:
	@tmp=$$(mktemp); \
	cd $(CUE_DIR) && $(CUE) export -e generated --out text > $$tmp; \
	if ! diff -u $(WORKLOADS) $$tmp; then \
		echo "drift DETECTED: run 'make generate' and commit templates/workloads.yaml"; \
		rm -f $$tmp; exit 1; \
	fi; \
	rm -f $$tmp; \
	echo "drift OK: no diff"

## Helm chart lint.
lint:
	$(HELM) lint $(CHART_DIR)

## Only the allowed Helm holes may appear in the generated manifest.
hole-scan:
	$(INFRA_PYTHON) $(CHART_DIR)/hack/hole_scan.py $(WORKLOADS)

## Every render: only opendealbook images, a web Service, no Ingress/HTTPRoute, the
## pull Secrets its values ask for (default, another name, chart-made login), a
## migration hook Job at the tag its values ask for, and Deployments running as the
## ServiceAccount its values ask for (default, another name, existing one). A
## chart-made login missing its registry, username or password must not render.
render-scan:
	$(HELM) template $(RELEASE) $(CHART_DIR) | \
		$(INFRA_PYTHON) $(CHART_DIR)/hack/render_scan.py --service-account $(RELEASE)-opendealbook --pull-secret opendealbook-ghcr-pull --migrations-tag 0.1.0
	$(HELM) template $(RELEASE) $(CHART_DIR) --set 'imagePullSecrets[0].name=other-pull' | \
		$(INFRA_PYTHON) $(CHART_DIR)/hack/render_scan.py --service-account $(RELEASE)-opendealbook --pull-secret other-pull --migrations-tag 0.1.0
	$(HELM) template $(RELEASE) $(CHART_DIR) \
		--set 'imageCredentials.registry=ghcr.io,imageCredentials.username=puller,imageCredentials.password=pa"ss' | \
		$(INFRA_PYTHON) $(CHART_DIR)/hack/render_scan.py --service-account $(RELEASE)-opendealbook --pull-secret opendealbook-ghcr-pull --credentials ghcr.io puller 'pa"ss' --migrations-tag 0.1.0
	$(HELM) template $(RELEASE) $(CHART_DIR) --set migrationsImage.tag=sha-abc1234 | \
		$(INFRA_PYTHON) $(CHART_DIR)/hack/render_scan.py --service-account $(RELEASE)-opendealbook --pull-secret opendealbook-ghcr-pull --migrations-tag sha-abc1234
	$(HELM) template $(RELEASE) $(CHART_DIR) --set serviceAccount.name=custom-sa | \
		$(INFRA_PYTHON) $(CHART_DIR)/hack/render_scan.py --service-account custom-sa --pull-secret opendealbook-ghcr-pull --migrations-tag 0.1.0
	$(HELM) template $(RELEASE) $(CHART_DIR) --set serviceAccount.create=false,serviceAccount.name=existing-sa | \
		$(INFRA_PYTHON) $(CHART_DIR)/hack/render_scan.py --service-account existing-sa --service-account-exists --pull-secret opendealbook-ghcr-pull --migrations-tag 0.1.0
	@rc=0; \
	for keys in registry username password "registry username" "registry password" "username password"; do \
		sets=$$(printf -- '--set imageCredentials.%s=x ' $$keys); \
		if out=$$($(HELM) template $(RELEASE) $(CHART_DIR) $$sets 2>&1); then \
			echo "partial-credentials FAILED: rendered with only: $$keys"; rc=1; \
		elif ! echo "$$out" | grep -q "at '/imageCredentials'"; then \
			echo "partial-credentials FAILED: wrong error with only: $$keys"; echo "$$out"; rc=1; \
		fi; \
	done; \
	[ $$rc -eq 0 ] && echo "partial-credentials OK: every partial imageCredentials is rejected"

## Render the chart and cue-vet every emitted object against the k8s schemas.
rendered-vet:
	@tmp=$$(mktemp -d); \
	mkdir -p $$tmp/cue.mod; \
	printf 'module: "example.com/rendered@v0"\nlanguage: version: "v0.17.1"\n' > $$tmp/cue.mod/module.cue; \
	cp $(CUE_DIR)/k8s.cue $$tmp/; \
	printf 'package opendealbook\n\n#AnyResource: #Deployment | #Service | #ServiceAccount | #Ingress | #HTTPRoute | #Job\n' > $$tmp/check.cue; \
	$(HELM) template $(RELEASE) $(CHART_DIR) > $$tmp/rendered.yaml; \
	( cd $$tmp && $(CUE) vet -c ./*.cue rendered.yaml -d '#AnyResource' ) && \
		echo "rendered-vet OK" || { rm -rf $$tmp; exit 1; }; \
	rm -rf $$tmp

validate: vet drift lint hole-scan render-scan rendered-vet
	@echo "validate OK"
