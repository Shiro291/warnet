#!/usr/bin/env bash
# Warnet -> GitHub backup (run this where you can log in to GitHub).
#   ./sync-to-github.sh          make the GitHub repository match this folder
#   ./sync-to-github.sh --check  report whether GitHub matches this folder, push nothing
#
# The local folder wins: files that differ are overwritten, files deleted locally
# are deleted on GitHub. Nothing is force-pushed and the history is never rewritten.
#
# Other target:  WARNET_GIT_URL=git@github.com:Shiro291/warnet.git ./sync-to-github.sh
set -euo pipefail
cd "$(dirname "$0")"

REPO_URL="${WARNET_GIT_URL:-https://github.com/Shiro291/warnet.git}"
MIRROR=".github-sync/warnet"
MODE=push
[ "${1:-}" = "--check" ] && MODE=check

command -v git >/dev/null 2>&1 || { echo "git is not installed - https://git-scm.com/downloads"; exit 1; }

# --- a private clone of the repository (kept between runs) -------------------
if [ ! -d "$MIRROR/.git" ]; then
  rm -rf "$MIRROR"
  echo "Cloning $REPO_URL ..."
  git clone --quiet "$REPO_URL" "$MIRROR" 2>/dev/null || git clone --quiet "$REPO_URL" "$MIRROR"
fi
git -C "$MIRROR" remote set-url origin "$REPO_URL"
git -C "$MIRROR" fetch --quiet origin
if git -C "$MIRROR" rev-parse --verify --quiet origin/main >/dev/null; then
  git -C "$MIRROR" reset --hard --quiet origin/main      # start from what GitHub has now
else
  git -C "$MIRROR" checkout --quiet -B main              # empty repository: first backup
fi

# --- copy the project into the clone (same exclusions as .gitignore) ---------
tar -c \
    --exclude=.git --exclude=.github-sync --exclude=.vercel --exclude=dist \
    --exclude=data --exclude=.venv --exclude=__pycache__ --exclude=.pytest_cache \
    --exclude=build --exclude=target \
    --exclude='*.pyc' --exclude='*.log' --exclude='*.pid' --exclude=agent.cfg \
    --exclude=/server/.env \
    --exclude=warnet.ico --exclude=warnet.png \
    --exclude=warnet-launcher --exclude=warnet-launcher.exe \
    --exclude=WarnetAgent.exe \
    -C . . | tar -x -C "$MIRROR" --exclude=.git
git -C "$MIRROR" ls-files | while IFS= read -r f; do
  [ -e "$f" ] || rm -f "$MIRROR/$f"                      # deleted locally -> deleted on GitHub
done
git -C "$MIRROR" add -A

# --- compare / commit / push ---------------------------------------------------
if git -C "$MIRROR" diff --cached --quiet; then
  echo "GitHub already matches this folder ($(git -C "$MIRROR" ls-files | wc -l) files)."
  exit 0
fi
if [ "$MODE" = check ]; then
  echo "GitHub does NOT match this folder. Changes not pushed:"
  git -C "$MIRROR" diff --cached --stat | tail -n 40
  exit 1
fi
echo "Uploading $(git -C "$MIRROR" diff --cached --name-only | wc -l) changed file(s) ..."
git -C "$MIRROR" -c user.name="${GIT_AUTHOR_NAME:-$(git config user.name || echo 'warnet')}" \
                  -c user.email="${GIT_AUTHOR_EMAIL:-$(git config user.email || echo 'warnet@localhost')}" \
    commit --quiet -m "Sync from local folder: $(date '+%Y-%m-%d %H:%M')"
git -C "$MIRROR" push --quiet -u origin main || {
  echo "Push failed. If this is a login problem: run 'git push' once by hand in $MIRROR,"
  echo "or create a token at https://github.com/settings/tokens and put it in the URL (WARNET_GIT_URL)."
  exit 1
}
echo "[ok] GitHub matches this folder: $(git -C "$MIRROR" ls-files | wc -l) files, commit $(git -C "$MIRROR" rev-parse --short HEAD)"
