![Tournamenter](midia/Tournamenter.png)

Tournamenter Manager runs local Tournamenter servers on Windows, Linux and macOS. Each server can use its own name, port, database, password, logo and extensions. The installer includes Electron, the Tournamenter server, its exported web interface and npm for managing optional extensions. Running the standard server requires only the computer and its local network.

## Run an event

Install Tournamenter from the Windows setup, the macOS disk image or the Linux Debian package. Linux also has an AppImage. Open **Servers → New Server**, enter an identifier and configure the server. Choose **Save**, turn on **Start server**, then choose **Open App**. Other computers, projectors and scoring tablets on the same network can use the LAN address in that menu. The host computer must allow incoming connections on the configured port.

The manager reads existing server definitions from `FileModels/servers` in the Tournamenter application data directory. Their database locations, passwords and selected extensions carry over. New servers start with an empty extension selection. Deleting a server definition leaves the tournament database on disk. **Developer → Open AppData Folder** opens the data directory.

Under **Database file or folder**, choose **File** for an existing `.db`, or **Folder** to use the event's `<APP_UID>.db` inside a directory. Profiles without a saved `APP_UID` use their server identifier. Renaming a legacy profile keeps its saved event identifier. Two profiles in one manager cannot run against the same database at the same time.

To use an optional plugin, including OBR, stop running servers and open **Extensions → Configure**. Enter a trusted npm package, a GitHub repository URL, or choose a local npm `.tgz` file and click **Install**. In each server that needs the plugin, select it under **Use Extensions**, save and start the server. **Update** follows the dependency source recorded for that package, including a fork. To change the source or switch to a newer archive, install the new URL or file. **Uninstall** removes the user-installed copy. The top-right menu opens the project releases page for application updates.

Prepare extensions before taking the event computer offline. Packages must include their built runtime files. Installation disables lifecycle scripts, so a plugin that generates its browser assets in `prepare` should be built and packed by its publisher first. An offline install from `.tgz` works when dependencies are bundled in the archive or already in npm's local cache. A GitHub install requires Git and network access. An old profile referring to an unavailable extension shows it as **not installed**. Reinstall the package to use the original event rules, or deselect it and save to explicitly start that profile without it.

## Develop and package

Use Node.js 24 LTS or later and npm. Check out TournamenterApp and Tournamenter as sibling directories. The server repository and tested commit are in [runtime-sources.json](runtime-sources.json). From the Tournamenter directory run the following commands.

```sh
npm ci
npm run build
```

From TournamenterApp run the following commands.

```sh
npm ci
npm test
npm run stage
npm start
```

The staging step installs the server's locked production dependencies and copies its built interface into the application's runtime directory. Use `npm run stage -- /path/to/core` for another server checkout. Repeat staging after a server change.

Run `npm run dist` on the target OS to create the native installer in `dist/`. The GitHub Actions workflow builds on Windows, Ubuntu, macOS Intel and macOS Apple Silicon. It installs or extracts each artifact, verifies the runtime contains only the server and npm, starts an event with an empty extension selection, and checks that a team survives a restart. It also installs a sample extension from a local archive, enables it on the server, and recovers its profile after uninstalling it. A legacy profile test reads and updates an event using its saved `APP_UID` and checks that opening the same database twice is refused. The workflow attaches the installers to the successful run.

The macOS development build signs the application bundle ad hoc. The installer test copies the application out of its disk image and verifies its code and resources with `codesign --verify --deep --strict`. An identified publisher and notarized macOS distribution require Developer ID credentials. Signed Windows distribution requires a Windows signing identity.

`npm run smoke` exercises a staged development checkout. `npm run smoke -- /path/to/installed/executable` exercises an installer output. Linux headless builds can run the command with `xvfb-run -a`.
