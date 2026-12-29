# Contributing to Tilez

Thank you for wanting to help. Issues, ideas, drivers and code are all welcome.

## Before you write code

- **A small fix:** just send it.
- **Something larger, or a change in how Tilez works:** open an issue first. It saves you work on something that doesn't fit, or that is being built already.
- **Support for a device:** start with a [driver of your own](templates/driver/README.md). It works without a change to Tilez. If it could serve many people, propose in an issue to build it in.

## How a pull request comes in

This repository is a copy. The work happens in a private one, and an export brings it here. So a pull request is **never merged on GitHub**:

1. You open the pull request here. It is reviewed here, like anywhere else.
2. Once it is accepted, your change is applied in the private repository, **with you as its author**.
3. The next export brings it here as a commit of its own, in your name: first on the branch `next`, and once the tests and builds have passed there, on `main`. That closes your pull request. GitHub then shows it as "Closed" and not as "Merged": the commit is what counts.

If something in your change has to be adapted on the way, the pull request says what.

Please make one pull request per change, against `main`.

## Sign your work

Every commit needs a line at its end that says you may contribute it:

```
Signed-off-by: Your Name <you@example.com>
```

`git commit --signoff` adds it. With it you agree to the [Developer Certificate of Origin](https://developercertificate.org/): in short, that you wrote the change, or have the right to pass it on, under this project's [license](LICENSE). There is nothing else to sign. The name and the e-mail address are those of your commit, and become public with it. GitHub's no-reply address is fine.

## Written with AI

Most of Tilez was written with AI, so contributions may be too, if:

- **you have tested it**, on a real device where it is about one;
- **you can explain every line** when asked;
- **you say so** in the pull request: which tool, and for what.

A pull request that doesn't meet this is closed, with a link to this page.

## The code

- **Where things go:** [docs/code-structure.md](docs/code-structure.md).
- **Style:** as the code around it. TypeScript has 4 spaces, single quotes and semicolons, braces also around one line, and types on everything exported. Files are named `like_this.ts`. Texts are in American English.
- **The device and the network** are reached only through `@tilez/bridge`, never from the page directly. The same code has to work in every shell and in a browser.
- **Tests:** a fix comes with a test that fails without it, and new behavior with tests of its own. They go in the package's `test` folder.
- **No real homes:** addresses, device names, keys and recordings in tests and examples are made up.

Before you send it:

```sh
pnpm typecheck
pnpm test
pnpm build:web
```

[scripts/browser-check](scripts/browser-check/README.md) helps to look at a change in Chrome, with a made-up home.

## What the comments refer to

The comments in the code were written for the private repository, and sometimes point to things you can't see:

- **Numbers such as "SV-4" or "HB-19"**, and names such as `docs/specs/…`, are requirements in the project's own specifications.
- **"The owner"** is the maintainer, with a decision or a wish, often with its date.
- **Issue numbers** may be from the private repository. Those in the commits of this one are its own.
- **"Casa"** is the working name of Tilez.

If a comment matters to you and can't be understood without its document, ask in an issue. That is a flaw in the comment.
