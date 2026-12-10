set -euo pipefail
# With test files as args: targeted gate for the area a change touches. No args: full suite (release prep).
if [ $# -gt 0 ]; then
  OCULIST_TEST_TIMEOUT_SCALE=3 node --test --test-concurrency=2 "$@"
else
  npm test
fi
