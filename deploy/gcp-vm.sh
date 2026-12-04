#!/usr/bin/env bash
# The Cloud server's machine on Google Cloud (docs/hosting.md "On the tailnet"): one small Ubuntu VM in the
# company's project, made ready by setup-vm.sh --tailnet. It opens no web ports: people reach it over the tailnet.
#
#   gcloud auth login                      (once, as someone who may create machines in the project)
#   bash deploy/gcp-vm.sh                  creates it and runs setup-vm.sh --tailnet on it
#
# Costs money while it exists (an e2-medium and a 40 GB disk: roughly $25–30 a month). Delete it with
#   gcloud compute instances delete foundation-cloud --project "$PROJECT" --zone "$ZONE"
# (that deletes its disk, and with it the server's data: take a backup first).
set -euo pipefail

PROJECT="${GCP_PROJECT:-foundation-515803}"
ZONE="${GCP_ZONE:-us-west1-b}"
NAME="${GCP_VM_NAME:-foundation-cloud}"
TYPE="${GCP_MACHINE_TYPE:-e2-medium}"

command -v gcloud >/dev/null || { echo "Install the Google Cloud CLI first: https://cloud.google.com/sdk/docs/install" >&2; exit 1; }

if gcloud compute instances describe "$NAME" --project "$PROJECT" --zone "$ZONE" >/dev/null 2>&1; then
  echo "$NAME already exists in $PROJECT ($ZONE): running setup on it again."
else
  gcloud services enable compute.googleapis.com --project "$PROJECT"
  gcloud compute instances create "$NAME" \
    --project "$PROJECT" --zone "$ZONE" --machine-type "$TYPE" \
    --image-family ubuntu-2404-lts-amd64 --image-project ubuntu-os-cloud \
    --boot-disk-size 40GB --boot-disk-type pd-balanced \
    --labels app=foundation \
    --shielded-secure-boot
  echo "Waiting for SSH…"
  for _ in $(seq 1 30); do
    gcloud compute ssh "$NAME" --project "$PROJECT" --zone "$ZONE" --command true >/dev/null 2>&1 && break
    sleep 10
  done
fi

gcloud compute ssh "$NAME" --project "$PROJECT" --zone "$ZONE" --command \
  'curl -fsSL https://raw.githubusercontent.com/joshleong/Foundation/main/deploy/setup-vm.sh -o setup-vm.sh && sudo bash setup-vm.sh --tailnet'

cat <<EOF

  Next, on the machine (gcloud compute ssh $NAME --project $PROJECT --zone $ZONE):
    sudo nano /opt/foundation/deploy/tailnet.env      TS_AUTHKEY, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET
    cd /opt/foundation && sudo docker compose -f deploy/compose.tailnet.yml --env-file deploy/tailnet.env up -d --build
EOF
