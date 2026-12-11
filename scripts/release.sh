#!/usr/bin/env bash
# Build, notarize, check and (with --publish) publish an OpenSlidePlayer release.
#
#   scripts/release.sh            build and check everything for the version in package.json
#   scripts/release.sh --publish  ... then tag, publish the GitHub release and update the cask
#
# Needs: Developer ID Application certificate in the login keychain, a notarytool
# keychain profile (NOTARY_PROFILE), `gh` logged in with push
# rights to REPO (default bassner/openslideplayer) and TAP (default bassner/homebrew-tap).
#
# Release assets: the notarized DMG (for people and Homebrew), the zip of the same
# stapled app with latest-mac.yml (for the in-app updater), the blockmaps and SHA256SUMS.
# Order: tag on origin, draft release with every asset, every asset downloaded back and
# compared, then the draft becomes the latest release (from here installed copies see
# it), then the cask.
set -euo pipefail

cd "$(dirname "$0")/.."
die() { echo "error: $*" >&2; exit 1; }

publish=0
case "${1:-}" in
  --publish) publish=1 ;;
  "") ;;
  *) die "usage: scripts/release.sh [--publish]" ;;
esac

repo=${REPO:-bassner/openslideplayer}
tap=${TAP:-bassner/homebrew-tap}
profile=${NOTARY_PROFILE:?set NOTARY_PROFILE to your notarytool keychain profile}
identity="Developer ID Application: $(node -p 'require("./package.json").build.mac.identity')"
version=$(node -p 'require("./package.json").version')
tag="v$version"
out="release"
app="$out/mac-arm64/OpenSlidePlayer.app"
dmg="OpenSlidePlayer-$version-arm64.dmg"
zip="OpenSlidePlayer-$version-arm64-mac.zip"
source="OpenSlidePlayer-$version-source.tar.gz"
packages="OpenSlidePlayer-$version-bundled-packages.tar.gz"
ffmpeg="OpenSlidePlayer-$version-ffmpeg-source.tar.gz"
electron="OpenSlidePlayer-$version-electron-source.tar.gz"
assets=("$dmg" "$zip" "$zip.blockmap" latest-mac.yml "$source" "$packages" "$ffmpeg" "$electron" SHA256SUMS)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# x.y.z only (no pre-releases are published).
newer() { python3 -I -c 'import sys; a,b=(tuple(map(int,v.split("."))) for v in sys.argv[1:]); sys.exit(0 if a>b else 1)' "$1" "$2"; }
# The newest published version on GitHub, or nothing when there is none yet. A
# failed lookup stops the script (it must never read as "no release yet").
newest_published() {
  local tags
  tags=$(gh api --paginate "repos/$repo/releases?per_page=100" -q '.[] | select(.draft == false) | .tag_name') ||
    die "cannot list the releases of $repo"
  printf '%s\n' "$tags" | sed -n 's/^v\([0-9]*\.[0-9]*\.[0-9]*\)$/\1/p' | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1
}

notarize() {
  xcrun notarytool submit "$1" --keychain-profile "$profile" --wait --output-format json > "$work/notary.json" ||
    die "notarization of $1 failed: $(cat "$work/notary.json")"
  node -e 'const r=require(process.argv[1]);if(r.status!=="Accepted"){console.error(JSON.stringify(r));process.exit(1)}' "$work/notary.json" ||
    die "notarization of $1 was not accepted (xcrun notarytool log <id> --keychain-profile $profile)"
}

# ---- preconditions --------------------------------------------------------------
[[ "$(git rev-parse --abbrev-ref HEAD)" == main ]] || die "releases are cut from main"
[[ -z "$(git status --porcelain)" ]] || die "the working tree is not clean"
git fetch --quiet origin main
[[ "$(git rev-parse HEAD)" == "$(git rev-parse origin/main)" ]] || die "main is not the same as origin/main (push or pull first)"
source_sha=$(git rev-parse HEAD)
xcrun notarytool history --keychain-profile "$profile" >/dev/null || die "notary profile $profile does not work"
gh auth status >/dev/null 2>&1 || die "gh is not logged in"
if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
  [[ "$(git rev-parse "$tag^{commit}")" == "$source_sha" ]] || die "tag $tag exists on another commit"
fi
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "version $version is not x.y.z"
latest=$(newest_published)
if [[ -n "$latest" && "$latest" != "$version" ]]; then
  newer "$version" "$latest" || die "$version is not newer than the latest release $latest"
fi

# ---- build (skipped when this commit is already built) ---------------------------
if [[ -f "$out/SHA256SUMS" && "$(cat "$out/build-key" 2>/dev/null)" == "$source_sha" ]] &&
  (cd "$out" && shasum -a 256 -c --quiet SHA256SUMS); then
  echo "release: using the release already built in $out"
else
  rm -rf "$out"
  npm ci
  # allowScripts lets only esbuild run install scripts, so npm ci leaves the
  # Electron binary out. Fetch it once here: parallel test workers that load
  # electron would each start the download and collide.
  node node_modules/electron/install.js
  npm test
  npm run fetch-node
  npm run build
  # Signed with the Developer ID and the hardened runtime; notarized below. The zip
  # target (not dir) makes electron-builder write app-update.yml into the app.
  npx electron-builder --mac zip --arm64 --publish never
  [[ -d "$app" ]] || die "no app at $app"
  [[ -f "$app/Contents/Resources/app-update.yml" ]] || die "the app has no update feed (app-update.yml)"
  rm -f "$out/$zip" "$out/$zip.blockmap" "$out/latest-mac.yml"
  ditto -c -k --keepParent "$app" "$work/app.zip"
  notarize "$work/app.zip"
  xcrun stapler staple "$app"
  # DMG and updater zip from the stapled app, without signing it again. Only the
  # zip goes into latest-mac.yml (dmg.writeUpdateInfo is off): the DMG changes
  # below when it is signed and stapled.
  npx electron-builder --prepackaged "$app" --mac dmg zip --arm64 \
    -c.mac.identity=null -c.mac.notarize=false --publish never
  codesign --force --sign "$identity" --timestamp "$out/$dmg"
  notarize "$out/$dmg"
  xcrun stapler staple "$out/$dmg"
  # Source downloads beside the binaries (AGPL section 6, LGPL 2.1 section 4):
  # OSP at this commit; the npm packages compiled into it (electron-updater's
  # TypeScript is in its out/*.js.map, field sourcesContent); FFmpeg, which
  # Electron ships as libffmpeg.dylib, at the revision Chromium pins; Electron's
  # source with its FFmpeg patches and build settings.
  git archive --format=tar.gz --prefix="openslideplayer-$version/" -o "$out/$source" "$source_sha"
  mkdir -p "$work/packages"
  while read -r spec; do
    [[ -n "$spec" ]] && npm pack --silent "$spec" --pack-destination "$work/packages" >/dev/null
  done < dist/bundled-packages.txt
  cp dist/THIRD-PARTY-NOTICES.txt "$work/packages/"
  tar -czf "$out/$packages" -C "$work" packages
  electron_version=$(node -p 'require("./node_modules/electron/package.json").version')
  chrome_version=$(ELECTRON_RUN_AS_NODE=1 "$(node -p 'require("electron")')" -p process.versions.chrome)
  ffmpeg_rev=$(curl -fsSL "https://chromium.googlesource.com/chromium/src/+/refs/tags/$chrome_version/DEPS?format=TEXT" | base64 -d |
    sed -nE "s/^[[:space:]]*'ffmpeg_revision': '([0-9a-f]{40})'.*/\1/p")
  [[ ${#ffmpeg_rev} -eq 40 ]] || die "cannot find the FFmpeg revision of Chromium $chrome_version"
  curl -fsSL -o "$out/$ffmpeg" "https://chromium.googlesource.com/chromium/third_party/ffmpeg/+archive/$ffmpeg_rev.tar.gz"
  curl -fsSL -o "$out/$electron" "https://codeload.github.com/electron/electron/tar.gz/refs/tags/v$electron_version"
  printf '%s %s %s\n' "$electron_version" "$chrome_version" "$ffmpeg_rev" > "$out/third-party-versions"
  (cd "$out" && shasum -a 256 "${assets[@]:0:${#assets[@]}-1}" > SHA256SUMS)
  printf '%s' "$source_sha" > "$out/build-key"
fi

# ---- checks ---------------------------------------------------------------------
for a in "${assets[@]}"; do [[ -f "$out/$a" ]] || die "$a was not built"; done
grep -q "^version: $version$" "$out/latest-mac.yml" || die "latest-mac.yml does not name $version"
grep -q "url: $zip$" "$out/latest-mac.yml" || die "latest-mac.yml does not point to $zip"
[[ "$(grep -c 'url: ' "$out/latest-mac.yml")" == 1 ]] || die "latest-mac.yml names more than the zip"
codesign --verify --deep --strict "$app" || die "the app's signature is broken"
xcrun stapler validate "$app" >/dev/null || die "the app has no notarization ticket"
spctl -a -t exec "$app" 2>/dev/null || die "Gatekeeper rejects the app"
spctl -a -t open --context context:primary-signature "$out/$dmg" 2>/dev/null || die "Gatekeeper rejects the DMG"
hdiutil verify -quiet "$out/$dmg" || die "the DMG is damaged"
# The manifest describes this zip.
node - "$out/latest-mac.yml" "$out/$zip" <<'JS' || die "latest-mac.yml does not match $zip"
const fs = require('fs'), crypto = require('crypto');
const [yml, zip] = process.argv.slice(2);
const text = fs.readFileSync(yml, 'utf8');
const sha = crypto.createHash('sha512').update(fs.readFileSync(zip)).digest('base64');
const size = fs.statSync(zip).size;
if (!text.includes(`sha512: ${sha}`) || !text.includes(`size: ${size}`)) process.exit(1);
JS
# The zip and the DMG hold the stapled app with the update feed.
check_app() {
  codesign --verify --deep --strict "$1" || die "$2: broken signature"
  xcrun stapler validate "$1" >/dev/null || die "$2: no notarization ticket"
  [[ "$(plutil -extract CFBundleShortVersionString raw "$1/Contents/Info.plist")" == "$version" ]] || die "$2: not version $version"
  grep -q "repo: ${repo#*/}" "$1/Contents/Resources/app-update.yml" || die "$2: the update feed is not $repo"
}
rm -rf "$work/unzip" && mkdir "$work/unzip" && ditto -x -k "$out/$zip" "$work/unzip"
check_app "$work/unzip/OpenSlidePlayer.app" "the app in $zip"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$work/mnt" "$out/$dmg"
status=0
(check_app "$work/mnt/OpenSlidePlayer.app" "the app in $dmg") || status=$?
hdiutil detach -quiet "$work/mnt"
[[ $status -eq 0 ]] || exit 1
dmg_sha=$(awk -v f="$dmg" '$2==f{print $1}' "$out/SHA256SUMS")
sed -e "s/@VERSION@/$version/g" -e "s/@SHA256@/$dmg_sha/g" packaging/homebrew/openslideplayer.rb > "$out/openslideplayer.rb"

echo
echo "release $version built and checked in $out/:"
for a in "${assets[@]}"; do echo "  $a"; done
if [[ $publish -eq 0 ]]; then
  echo "Nothing was published. Run again with --publish to publish it."
  exit 0
fi

# ---- publish ----------------------------------------------------------------------
verify_remote() {
  rm -rf "$work/check" && mkdir "$work/check"
  gh release download "$tag" -R "$repo" -D "$work/check" -p '*' >/dev/null
  for a in "${assets[@]}"; do
    [[ -f "$work/check/$a" ]] || die "$a is missing from the release"
    cmp -s "$work/check/$a" "$out/$a" || die "$a on GitHub differs from the local release"
  done
}

state=$(gh release view "$tag" -R "$repo" --json isDraft -q .isDraft 2>/dev/null || echo absent)
if [[ "$state" == false ]]; then
  echo "release: $tag is already published; checking it"
  verify_remote
else
  [[ "$(git rev-parse HEAD)" == "$source_sha" ]] || die "the checkout moved from $source_sha during the release"
  git rev-parse -q --verify "refs/tags/$tag" >/dev/null || git tag -a "$tag" -m "OpenSlidePlayer $version" "$source_sha"
  remote=$(git ls-remote origin "refs/tags/$tag^{}" | awk '{print $1}')
  if [[ -z "$remote" ]]; then
    git push origin "refs/tags/$tag"
  else
    [[ "$remote" == "$source_sha" ]] || die "tag $tag on origin points to $remote, not $source_sha"
  fi
  if [[ "$state" == absent ]]; then
    read -r electron_version chrome_version ffmpeg_rev < "$out/third-party-versions"
    cat > "$work/notes.md" <<NOTES
OpenSlidePlayer $version for Macs with Apple silicon (macOS 13.5 or later).

Install: open the DMG and drag OpenSlidePlayer to Applications, or \`brew install --cask bassner/tap/openslideplayer\`.

**Source code** (OpenSlidePlayer is free software under the GNU AGPL 3.0):
- \`$source\`: OpenSlidePlayer at this release (also https://github.com/$repo/tree/$tag). Build steps in its README.
- \`$packages\`: the npm packages compiled into the app, as published. electron-updater's TypeScript is in its \`out/*.js.map\` files (field \`sourcesContent\`).
- \`$ffmpeg\`: FFmpeg (LGPL 2.1), which Electron $electron_version ships as \`libffmpeg.dylib\`: Chromium $chrome_version's revision $ffmpeg_rev.
- \`$electron\`: Electron $electron_version source, with its FFmpeg patches and build settings.

The other packages inside the app keep their files as published, except \`@open-slide/core\`: OpenSlidePlayer switches off its editor and agent panel (\`scripts/patch-open-slide.mjs\` and \`src/main/core-patch.ts\` in the source archive). All licenses are in the app under Help → Third-Party Licenses.
NOTES
    gh release create "$tag" -R "$repo" --draft --verify-tag --title "OpenSlidePlayer $version" --notes-file "$work/notes.md"
  fi
  # While it is a draft, upload every asset again (replacing any from an earlier,
  # cut-short run that may come from another build), then compare all of them.
  for a in "${assets[@]}"; do gh release upload --clobber "$tag" -R "$repo" "$out/$a"; done
  verify_remote
  # Nothing as new was published meanwhile.
  latest=$(newest_published)
  [[ -z "$latest" ]] || newer "$version" "$latest" || die "$latest was published meanwhile; $tag stays a draft"
  gh release edit "$tag" -R "$repo" --draft=false --latest
  echo "release: $tag published on $repo"
fi

# ---- Homebrew cask --------------------------------------------------------------------
gh repo clone "$tap" "$work/tap" -- --quiet --depth 1
mkdir -p "$work/tap/Casks"
cp "$out/openslideplayer.rb" "$work/tap/Casks/openslideplayer.rb"
if git -C "$work/tap" ls-files --error-unmatch Casks/openslideplayer.rb >/dev/null 2>&1 &&
  git -C "$work/tap" diff --quiet -- Casks/openslideplayer.rb; then
  echo "release: the cask already offers $version"
else
  git -C "$work/tap" add Casks/openslideplayer.rb
  # Same author as the OSP repo (its local user.email), unsigned like its commits.
  git -C "$work/tap" -c user.email="$(git config user.email)" -c commit.gpgsign=false \
    commit --quiet -m "Update OpenSlidePlayer to $version"
  git -C "$work/tap" push --quiet origin HEAD
  echo "release: cask updated in $tap"
fi
echo "release: done. https://github.com/$repo/releases/tag/$tag"
