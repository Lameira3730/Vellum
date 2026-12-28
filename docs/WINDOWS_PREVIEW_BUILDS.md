# Windows Preview Builds

The **Windows Preview Build** workflow creates an unsigned Windows x64 NSIS installer for testing. It builds the commit selected for the workflow run, keeps the application version unchanged, and uploads the installer as a GitHub Actions artifact. It does not create a GitHub Release or require updater signing secrets.

## Run a build

You can start a build in either of these ways:

- Push a commit to the dedicated `windows-testing` branch. That push starts the workflow for the pushed commit.
- In GitHub, open **Actions → Windows Preview Build → Run workflow**, select the branch to build, and run it. The workflow builds the selected branch's current commit.

## Download the installer

1. Open the **Windows Preview Build** workflow run that completed successfully.
2. Find **Artifacts** at the bottom of the run summary.
3. Download `vellum-windows-x64-<commit-sha>` and extract the downloaded ZIP.
4. Run the `.exe` inside the extracted folder to install that preview build.

Artifacts are retained for 7 days. The installer is an unsigned test build; Windows may display a SmartScreen prompt. Preview builds do not update the published release or updater feed.
