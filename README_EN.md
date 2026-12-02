# MoShu

MoShu is a local-first desktop workspace for writing long-form fiction. It keeps manuscripts, alternate drafts, characters, settings, and story timelines together, from the first chapter outline through review and finalization.

[简体中文](README.md) · [Русский](README_RU.md) · [Releases](https://github.com/Huasirf/moshu/releases)

## A look inside

Screenshots use the fictional project *Tide Post Office* in the desktop application.

### Writing workbench

Read or edit a chapter, switch draft versions, and keep its outline, references, and review findings open alongside it. The task box stays at the bottom of the writing area.

![MoShu writing workbench with manuscript and chapter inspector](docs/screenshots/writing-workbench.webp)

### Chapter blueprints

Plan each chapter's purpose, events, characters, and hook. Break its scenes into beats with a point of view, permitted disclosures, and word targets. A reference card can hold the whole background while a scene receives a selected excerpt.

![MoShu chapter blueprint with scenes and beats](docs/screenshots/chapter-plan.webp)

### Persona Author

Open the built-in author studio to work with conversations, reading notes, writing exercises, memory, and the author's own works.

![MoShu Persona Author studio](docs/screenshots/author-studio.webp)

[Writing exercises and feedback](docs/screenshots/author-learning.webp)

## What you can do

- Organize worldbuilding, rules, characters, assets, foreshadowing, and a story timeline. Search the local knowledge base by text or configure embeddings for vector search.
- Draft one chapter or a range from saved blueprints. Preview an insertion, rewrite, or expansion before accepting it.
- Review continuity, rule compliance, and prose, inspect suggested changes, and compare drafts before finalizing a chapter.
- Use the standard writer or select a Persona Author for a book. The built-in writer can bring accepted techniques and relevant reading experience into the book's existing constraints. A book can pin an author snapshot, and drafts record their writer provenance.

The optional standalone `author-core` service loads a local persona file and exposes a prose-writing endpoint on loopback. Its setup and protocol are documented separately. [Standalone service](author-core/README.md)

## Sample chapters

MoShu's built-in Persona Author used Gemini (model ID `gemini-3.8-flash`) to draft and revise two fictional chapters, *The Umbrella Repair Ticket* and *The Last Ferry*. The Chinese showcase includes the complete revised outputs, prompts, and review notes. [Read the sample chapters](docs/samples/gemini-persona-chapters.md)

## Run from source

Use Node.js 22 and pnpm 10 to match the repository CI. Packaged releases appear on the MoShu release page. [Releases](https://github.com/Huasirf/moshu/releases)

```bash
git clone https://github.com/Huasirf/moshu.git
cd moshu
pnpm install --frozen-lockfile
pnpm dev
```

Open Settings, then Model Configuration, and add a generation model. Supply your own endpoint and API key as required. MoShu supports OpenAI-compatible providers, Anthropic, Gemini, and local Ollama. Book data lives on your machine. Model calls and enabled online features send the material needed for the current operation to their configured services.

Use `pnpm build` to package the app for the current platform.

## Technical overview

Electron and Vite power the desktop shell. The interface uses React, TypeScript, Zustand, CodeMirror, Tailwind CSS, and Radix UI. Typed IPC connects the interface to the main process, which handles files and provider requests. The app uses SQLite through better-sqlite3 and LanceDB for vector indexes. Vitest exercises the application through the repository's Electron ABI test runner.

```bash
pnpm typecheck
pnpm lint
node scripts/run-tests.mjs
```

## Credits and license

MoShu is maintained by Huasirf and builds on zhangzhuowei/vela, whose upstream was created by heider-x. Code is credited to the respective authors and contributors. MoShu is distributed under GPL-3.0. [Original Vela](https://github.com/heider-x/vela) · [Direct upstream](https://github.com/zhangzhuowei/vela) · [GPL-3.0](LICENSE) · [Issues](https://github.com/Huasirf/moshu/issues)
