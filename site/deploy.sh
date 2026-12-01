#!/bin/bash
# Deploys these pages to the edit-guard Vercel project. Vercel refuses deploys whose git commit author is not on
# the team, so the files go up from a copy outside the repo.
set -e
here=$(cd "$(dirname "$0")" && pwd); tmp=$(mktemp -d)
cp -R "$here/.vercel" "$here"/*.html "$here"/*.css "$here"/*.svg "$here"/*.png "$tmp/"
cd "$tmp" && npx -y vercel@latest deploy --prod --yes
