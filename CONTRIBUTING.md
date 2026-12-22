# Contributing

Start with a focused change to one provider or one shared behavior. For new sites, describe the exact domain, supported UI languages, available test fixtures and any overlapping OpenCLI adapter. Do not submit real conversations or account data.

## Local checks

From a checkout with Node 22+ and Python 3.11+:

```sh
npm run check
npm test
python -X utf8 -m unittest discover -s benchmark
python -X utf8 benchmark/run.py examples/benchmark.json --replay examples/replay
```

These commands need no API keys, browser, Python packages or npm dependencies. With OpenCLI 2.1.0 installed globally, also run `npm run smoke`. It copies only plugin sources and manifests to a temporary directory, installs individual plugins and the bundle in isolated OpenCLI configs, and checks command discovery and adapter definitions. It never asks a live chat. The host may warn that esbuild is missing; these JavaScript-only adapters do not require it.

## Layout

- [plugins](plugins/) contains one directory per provider. `index.js` registers the commands, `provider.js` maps the site-specific options and URL shape, and `utils.js` implements DOM behavior. OpenCLI discovery looks for direct calls to `cli()` in the entry modules.
- [Shared code](plugins/_shared/) handles command behavior, origin checks, submission tracking, time budgets, uploads and continuation. Keep site-specific selectors in the provider.
- The [root entry](index.js) is for local directory installs. The [manifest](opencli-plugin.json) selects individual plugins for Git installs. Exercise both paths when changing registration.
- [Skills](skills/) must work when installed separately from the repository. Update both marketplace manifests and the user-facing docs if discovery changes.
- [Benchmark](benchmark/) is standard-library Python. Keep live requests opt-in. Replays must never open Chrome.

## Pull requests

Include an example, how it was tested, expected failure behavior, and any known UI limitations. Prefer small synthetic HTML/DOM fixtures. Never auto-accept agreements, bypass a challenge, replay an uncertain send, or log cookies. Keep Qwen preferences opt-in and test stale-pair rejection and single-click behavior. Document any external data transfer and test the preview path. For public releases, check the three READMEs, manifests, package version and license together.

By contributing, you agree to license your contributions under [Apache-2.0](LICENSE).
