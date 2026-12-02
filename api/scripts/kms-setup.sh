#!/usr/bin/env bash
# Moon: create Moon's signing keys in AWS KMS and a user that may only sign with them.
#
# Run it in AWS CloudShell (the >_ icon in the AWS console), which is already signed in:
#   curl -fsSL https://raw.githubusercontent.com/moon369org/moon-369/main/api/scripts/kms-setup.sh -o kms-setup.sh
#   bash kms-setup.sh us-west-2
#
# It is safe to run twice: existing keys and the user are reused. It prints the environment
# variables to paste into Vercel. Nothing secret is written to disk. Private keys never leave KMS.
set -euo pipefail
REGION="${1:-us-west-2}"
ED_ALIAS="alias/moon-ed25519"; PQ_ALIAS="alias/moon-mldsa87"; USER_NAME="moon-signer"
export AWS_DEFAULT_REGION="$REGION"

key_for_alias() { aws kms describe-key --key-id "$1" --query KeyMetadata.Arn --output text 2>/dev/null || true; }
make_key() { # $1 alias, $2 key spec, $3 description
  local arn; arn="$(key_for_alias "$1")"
  if [ -z "$arn" ] || [ "$arn" = "None" ]; then
    arn="$(aws kms create-key --key-spec "$2" --key-usage SIGN_VERIFY --description "$3" --query KeyMetadata.Arn --output text)"
    aws kms create-alias --alias-name "$1" --target-key-id "$arn"
    echo "Created $1" >&2
  else
    echo "Using existing $1" >&2
  fi
  echo "$arn"
}
raw_pub() { # $1 arn, $2 byte length -> base64url of the raw public key (the tail of the DER SubjectPublicKeyInfo)
  aws kms get-public-key --key-id "$1" --query PublicKey --output text |
    python3 -c "import sys,base64; d=base64.b64decode(sys.stdin.read().strip()); print(base64.urlsafe_b64encode(d[-$2:]).decode().rstrip('='))"
}

ED_ARN="$(make_key "$ED_ALIAS" ECC_NIST_EDWARDS25519 'Moon receipts: Ed25519 signing key')"
PQ_ARN="$(make_key "$PQ_ALIAS" ML_DSA_87 'Moon receipts: ML-DSA-87 post-quantum signing key (CNSA 2.0)')"
ED_PUB="$(raw_pub "$ED_ARN" 32)"
PQ_PUB="$(raw_pub "$PQ_ARN" 2592)"

# A test signature from each key, so a wrong algorithm shows up now rather than in production.
MSG="$(printf 'moon kms check' | base64)"
aws kms sign --key-id "$ED_ARN" --message "$MSG" --message-type RAW --signing-algorithm ED25519_SHA_512 --query Signature --output text >/dev/null
aws kms sign --key-id "$PQ_ARN" --message "$MSG" --message-type RAW --signing-algorithm ML_DSA_SHAKE_256 --query Signature --output text >/dev/null
echo "Both keys signed a test message" >&2

# A user that can call kms:Sign on these two keys and nothing else.
aws iam get-user --user-name "$USER_NAME" >/dev/null 2>&1 || { aws iam create-user --user-name "$USER_NAME" >/dev/null; echo "Created IAM user $USER_NAME" >&2; }
POLICY="$(python3 -c "import json,sys; print(json.dumps({'Version':'2012-10-17','Statement':[{'Effect':'Allow','Action':['kms:Sign'],'Resource':[sys.argv[1],sys.argv[2]]}]}))" "$ED_ARN" "$PQ_ARN")"
aws iam put-user-policy --user-name "$USER_NAME" --policy-name moon-sign-only --policy-document "$POLICY"
if [ "$(aws iam list-access-keys --user-name "$USER_NAME" --query 'length(AccessKeyMetadata)' --output text)" -ge 2 ]; then
  echo "$USER_NAME already has two access keys; delete an old one in IAM and run this again." >&2; exit 1
fi
read -r AKID SECRET < <(aws iam create-access-key --user-name "$USER_NAME" --query 'AccessKey.[AccessKeyId,SecretAccessKey]' --output text)

cat <<EOF

Paste these into Vercel (moon API project > Settings > Environment Variables).
Add them to Preview first, check a preview deployment, then add them to Production.

MOON_KMS_REGION=$REGION
MOON_KMS_ED25519=$ED_ARN
MOON_KMS_MLDSA=$PQ_ARN
MOON_KMS_ED25519_PUB=$ED_PUB
MOON_KMS_MLDSA_PUB=$PQ_PUB
MOON_AWS_ACCESS_KEY_ID=$AKID
MOON_AWS_SECRET_ACCESS_KEY=$SECRET

The secret access key is shown only this once.
EOF
