#!/usr/bin/env python3
"""Fail if a render, read from stdin, pulls an image from outside
ghcr.io/opendealbook/, exposes the web Service itself, runs a Deployment as
another ServiceAccount than expected, does not render exactly that ServiceAccount
(or renders any when it already exists), gives a pod other pull Secrets than expected,
does not migrate the database in one hook Job before the workloads roll, does not
create its own pull Secret before that Job and keep it for the workloads, or sets a
Nango env.
The images are published only there and are private, the platform repo owns the
Ingress and deploys no Nango, and Kubernetes refuses pods whose ServiceAccount does
not exist."""
import argparse
import base64
import json
import re
import sys

REGISTRY = "ghcr.io/opendealbook/"
IMAGE_RE = re.compile(r"^\s*(?:- )?image:\s*[\"']?([^\s\"']+)", re.M)
EXPOSURE_RE = re.compile(r"^kind: (Ingress|HTTPRoute)$", re.M)
SERVICE_RE = re.compile(r"^kind: Service$", re.M)
WEB_NAME_RE = re.compile(r"^  name: \S+-web$", re.M)
DEPLOYMENT_RE = re.compile(r"^kind: Deployment$", re.M)
SERVICE_ACCOUNT_RE = re.compile(r"^kind: ServiceAccount$", re.M)
NAME_RE = re.compile(r"^  name: (\S+)$", re.M)
POD_SERVICE_ACCOUNT_RE = re.compile(r"^      serviceAccountName: (\S+)$", re.M)
POD_OWNER_RE = re.compile(r"^kind: (Deployment|Job)$", re.M)
POD_PULL_SECRETS_RE = re.compile(r"^      imagePullSecrets:\n((?: +- name: \S+\n)+)", re.M)
SECRET_RE = re.compile(r"^kind: Secret$", re.M)
DOCKER_CONFIG_RE = re.compile(r"^type: kubernetes\.io/dockerconfigjson\ndata:\n  \.dockerconfigjson: (\S+)$", re.M)
JOB_RE = re.compile(r"^kind: Job$", re.M)
HOOK_RE = re.compile(r"^    helm\.sh/hook: (\S+)$", re.M)
HOOK_WEIGHT_RE = re.compile(r'^    helm\.sh/hook-weight: "(-?\d+)"$', re.M)
HOOK_DELETE_RE = re.compile(r"^    helm\.sh/hook-delete-policy: (\S+)$", re.M)
BACKOFF_LIMIT_RE = re.compile(r"^  backoffLimit: (\S+)$", re.M)
RESTART_POLICY_RE = re.compile(r"^      restartPolicy: (\S+)$", re.M)
DEADLINE_RE = re.compile(r"^  activeDeadlineSeconds: (\S+)$", re.M)
RESOURCES_RE = re.compile(r"^          resources:\n((?: {12,}\S.*\n)+)", re.M)
MIGRATION_RESOURCES = """\
            requests:
              cpu: 100m
              memory: 256Mi
            limits:
              memory: 512Mi
"""
COMMAND_RE = re.compile(r"^\s*(?:- )?(?:command|args):", re.M)
DATABASE_URL_RE = re.compile(
    r"- name: DATABASE_URL\n +valueFrom:\n +secretKeyRef:\n +name: opendealbook-secrets\n +key: DATABASE_URL$", re.M)
TMP_MOUNT_RE = re.compile(r"- name: (\S+)\n +mountPath: /tmp$", re.M)
EMPTY_DIR_RE = re.compile(r"- name: (\S+)\n +emptyDir:", re.M)
NANGO_ENV_RE = re.compile(r"^ +(- name: .*nango.*)$", re.M | re.I)

def registry_logins(secret):
    config = DOCKER_CONFIG_RE.search(secret)
    if not config:
        return None
    auths = json.loads(base64.b64decode(config[1]))["auths"]
    return {registry: base64.b64decode(entry["auth"]).decode() for registry, entry in auths.items()}

def service_account_problems(docs, expected, exists):
    accounts = [NAME_RE.search(d)[1] for d in docs if SERVICE_ACCOUNT_RE.search(d)]
    wanted = [] if exists else [expected]
    if accounts != wanted:
        yield f"ServiceAccounts rendered: {accounts}, expected {wanted}"
    for d in filter(DEPLOYMENT_RE.search, docs):
        account = POD_SERVICE_ACCOUNT_RE.search(d)[1]
        if account != expected:
            yield f"Deployment {NAME_RE.search(d)[1]} runs as ServiceAccount {account}, expected {expected}"

def pull_secret_problems(docs, listed, credentials):
    secrets = [d for d in docs if SECRET_RE.search(d)]
    wanted_logins = [{credentials[0]: ":".join(credentials[1:])}] if credentials else []
    if [registry_logins(s) for s in secrets] != wanted_logins:
        yield f"{len(secrets)} Secret(s) rendered, not exactly the {len(wanted_logins)} expected registry login(s)"
    wanted = sorted(listed + [NAME_RE.search(s)[1] for s in secrets])
    for d in filter(POD_OWNER_RE.search, docs):
        block = POD_PULL_SECRETS_RE.search(d)
        names = sorted(re.findall(r"name: (\S+)", block[1])) if block else []
        if names != wanted:
            yield f"{NAME_RE.search(d)[1]} pulls with {names}, expected {wanted}"

def migration_problems(docs, tag):
    hooks = [(d, HOOK_RE.search(d)) for d in docs if JOB_RE.search(d)]
    jobs = [d for d, hook in hooks if hook and set(hook[1].split(",")) == {"pre-install", "pre-upgrade"}]
    if len(jobs) != 1:
        yield f"{len(jobs)} pre-install,pre-upgrade hook Job(s) rendered, expected exactly 1 migration Job"
        return
    job = jobs[0]
    wanted = f"{REGISTRY}opendealbook-migrations:{tag}"
    if IMAGE_RE.findall(job) != [wanted]:
        yield f"migration Job runs {IMAGE_RE.findall(job)}, expected {wanted}"
    if not DATABASE_URL_RE.search(job):
        yield "migration Job does not get DATABASE_URL from opendealbook-secrets"
    if COMMAND_RE.search(job):
        yield "migration Job overrides the image's command"
    if BACKOFF_LIMIT_RE.findall(job) != ["0"] or RESTART_POLICY_RE.findall(job) != ["Never"]:
        yield (f"migration Job retries a failed migration: backoffLimit {BACKOFF_LIMIT_RE.findall(job)}, "
               f"restartPolicy {RESTART_POLICY_RE.findall(job)}, expected 0 and Never")
    if DEADLINE_RE.findall(job) != ["600"]:
        yield f"migration Job has activeDeadlineSeconds {DEADLINE_RE.findall(job)}, expected 600"
    if RESOURCES_RE.findall(job) != [MIGRATION_RESOURCES]:
        yield f"migration Job has resources {RESOURCES_RE.findall(job)}, expected {[MIGRATION_RESOURCES]}"
    mount = TMP_MOUNT_RE.search(job)
    if not mount or mount[1] not in EMPTY_DIR_RE.findall(job):
        yield "migration Job has no writable /tmp"

def hook_weight(doc):
    weight = HOOK_WEIGHT_RE.search(doc)
    return int(weight[1]) if weight else 0

def pull_secret_hook_problems(docs):
    hooks = [(d, HOOK_RE.search(d)) for d in docs if JOB_RE.search(d)]
    job_weights = [hook_weight(d) for d, hook in hooks if hook and "pre-install" in hook[1].split(",")]
    for secret in filter(SECRET_RE.search, docs):
        name = NAME_RE.search(secret)[1]
        hook = HOOK_RE.search(secret)
        if not hook or set(hook[1].split(",")) != {"pre-install", "pre-upgrade"}:
            yield f"pull Secret {name} is not a pre-install,pre-upgrade hook"
        if any(hook_weight(secret) >= weight for weight in job_weights):
            yield f"pull Secret {name} has hook weight {hook_weight(secret)}, not below the migration Job's {job_weights}"
        policy = HOOK_DELETE_RE.search(secret)
        if policy and policy[1] != "before-hook-creation":
            yield f"pull Secret {name} is deleted on {policy[1]}, before the workloads pull with it"

def main(rendered, service_account, service_account_exists, listed, credentials, migrations_tag):
    images = sorted(set(IMAGE_RE.findall(rendered)))
    bad = [f"image outside {REGISTRY}: {i}" for i in images if not i.startswith(REGISTRY)]
    bad += [f"exposure resource rendered: {kind}" for kind in EXPOSURE_RE.findall(rendered)]
    bad += [f"Nango env rendered: {line}" for line in NANGO_ENV_RE.findall(rendered)]
    docs = re.split(r"^---$", rendered, flags=re.M)
    if not any(SERVICE_RE.search(d) and WEB_NAME_RE.search(d) for d in docs):
        bad.append("web Service missing")
    bad += service_account_problems(docs, service_account, service_account_exists)
    bad += pull_secret_problems(docs, listed, credentials)
    bad += pull_secret_hook_problems(docs)
    bad += migration_problems(docs, migrations_tag)
    if bad:
        print(f"render-scan FAILED: {len(bad)} problem(s) in the render:")
        for problem in bad:
            print(f"  {problem}")
        return 1
    print(f"render-scan OK: web Service present, no Ingress/HTTPRoute, images: {', '.join(images)}")
    return 0

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--service-account", required=True)
    parser.add_argument("--service-account-exists", action="store_true")
    parser.add_argument("--pull-secret", action="append", required=True)
    parser.add_argument("--credentials", nargs=3, metavar=("REGISTRY", "USERNAME", "PASSWORD"))
    parser.add_argument("--migrations-tag", required=True)
    args = parser.parse_args()
    sys.exit(main(sys.stdin.read(), args.service_account, args.service_account_exists,
                  args.pull_secret, args.credentials, args.migrations_tag))
