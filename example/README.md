# Tiny release example

This original half-second composition uses a locally drawn SVG and system type.
From this directory, install its locked dependencies with `npm ci --ignore-scripts`,
install a local tarball of the utility with `npm install --no-save --package-lock=false /path/to/remotion-release-0.1.0.tgz`,
and provision the Remotion managed browser using Remotion's documented setup.
Run `npx --no-install remotion-release --destination /path/to/existing/output --preflight-only`
to test the pipeline, then omit `--preflight-only` for a full example release.
Use a destination outside this source project.
