# Commissioning Workspace
Commissioning Workspace is an open-source, cross-platform desktop application for managing industrial commissioning projects, from systemization and field verification to final handover. It supports asset management, test execution, deficiency resolution, document control, and readiness assessment within a structured workflow.

The application maintains traceable records of operational activities, enforces readiness-based stage transitions, and generates formal test reports and turnover packages. Local data storage enables offline operation, with integrated backup, recovery, and project transfer capabilities.

<img width="1920" height="1200" alt="Commissioning Workspace" src="https://github.com/user-attachments/assets/608ab007-ee40-4aeb-a17f-d06b5184193a" />

## Installation
- Download the latest release for Windows (x64), macOS (Apple silicon), or Linux (x64) from the [Releases](https://github.com/shanzhyilarionov/commissioning-workspace/releases/latest) page.
- For detailed guidance on using the application, refer to the [User Manual](https://github.com/shanzhyilarionov/commissioning-workspace/releases/latest/download/commissioning-workspace-user-manual.pdf).

## Development

Node.js 24 (recommended), stable Rust, and [Tauri system prerequisites](https://v2.tauri.app/start/prerequisites/) are required.

- Install dependencies: `npm ci`
- Run in development mode: `npm run tauri dev`
- Run type checks: `npm run check`
- Run tests: `npm test` and `cargo test --manifest-path src-tauri/Cargo.toml --locked`
- Build the application: `npm run tauri build`

## Feedback

Bug reports, feature requests, and feedback are welcome via [GitHub Issues](https://github.com/shanzhyilarionov/commissioning-workspace/issues) or [shangzh5@ualberta.ca](mailto:shangzh5@ualberta.ca).
