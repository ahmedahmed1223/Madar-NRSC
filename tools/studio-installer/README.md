# Madar Studio Manager candidate

The site still links to the released 10.7.0 installer and portable archives. New builds of this manager compare local installation receipts to the embedded list of verified packages when opened. Web releases alone cannot change these pins. A missing or unverifiable receipt is reported as unknown. To adopt a 10.7.0 installation, choose Install with its original ZIP in the same location. This verifies the distributed files before writing a receipt.

Choose the action and one or more apps. Use the default directory below or a dedicated writable local directory. Avoid drive roots, network paths, links and deep paths. Select Update only for an older managed installation. Repair verifies the current archive, stages clean files and carries additional document files forward. Exit from the tray first. Closing a window may leave the process running. Operations never kill it.

Remove unregisters the selected app from Start and Windows Installed Apps and retains the app folder next to its original location with a `.previous` suffix. Restore verifies it against the original ZIP before putting it back. Recovery requires both versions to remain in the approved list. Additional backups appear in sibling `.retained` folders. Review them before manually deleting any personal files. External settings stay in place. Registry integration and use of the actual Start menu require an isolated Windows user rehearsal before release. The manager does not run in the background or purge personal data.

In newly built apps press F1 for local bilingual help. Use `tests/help.ps1` for synthetic Graphics and Prompter screenshots and the isolated Playout training harness for the playlist image. Shared examples live under `public/studio-help`. For Playout build with the Windows 10.0.26100.0 SDK and verify the package against the unchanged Electron source pins. The version in package.json identifies the application, while the executable retains the runtime version.

## Optional approved catalog

Only a reviewed manager build can add versions. Pass a local JSON manifest with `-ApprovedCatalog`, the independently approved lowercase digest with `-ApprovedCatalogSha256` and the exact tested server version with `-ValidatedServer`. The manager verifies the embedded bytes and rejects mismatched platforms, server baselines, program names, repository URLs, duplicate versions and invalid lengths or hashes. The release owner must retain the installed and rollback versions for each app. The web release tag and files beside the manager cannot introduce new versions. The displayed server version identifies the review baseline. The manager makes no runtime query to a live newsroom.

Use the schema from `studio-packages.json`. Each entry names one of the three original apps, a stable version, an exact GitHub release URL for that version and the original archive name, its SHA-256, size, executable paths and validated server baseline. The default manager retains the embedded 10.7.0 set. The test inventory is evidence for those original archives only. No build here signs, approves or publishes updates.

Local version comparison runs on open and folder change. The separate Check button sends a credential-free HEAD request for applicable approved updates only. A response indicates availability by size, never integrity. For a single opted-in batch choose Update, tick the download checkbox and confirm. The manager checks availability, verifies every archive by hash before extraction, checks the installed executable path again immediately before switching, and leaves unavailable or running apps in place. A failed batch can be retried after exiting the affected app. Earlier successful apps remain installed.

Offline archives may be put under a version directory beside the manager, e.g. `10.7.0\MadarPrompter-Portable.zip`. When the catalog offers an upgrade, verified ZIPs are retained by digest in `.archives` inside the chosen installation root. Updates require a recoverable previous build. Restore rechecks the previous files against the trusted package and carries the newest operator documents into the restored build. Settings outside the install directory remain untouched. No certificate or live account is needed for the synthetic test `build.ps1 -CatalogTestsOnly`.

## Released 10.7.0 setup

Run **MadarStudioSetup-Windows-x64.exe** from a local fixed disk on Windows x64 with .NET Framework 4.8. Setup starts in Arabic. Choose **English** to change language, select one or more apps and click **Install selected**. No administrator rights, account credentials or background updater are needed. Setup never launches an application or configures a newsroom or output.

The download checkbox permits direct HTTPS downloads from the public GitHub release only after Install. To work offline, put the selected original ZIPs in the same folder as the installer and turn off downloads. Each file is verified against the exact embedded SHA-256 before extraction. A different ZIP, including an individually configured newsroom copy, fails verification. Move that ZIP elsewhere before retrying.

| App folder | Original release archive | Start shortcuts |
| --- | --- | --- |
| Playout | MadarPlayout-Windows-x64.zip | Madar Playout |
| Graphics | MadarGraphics-OGraf-Windows-x64.zip | Madar Graphics, Madar Studio OGraf |
| Prompter | MadarPrompter-Portable.zip | Madar Prompter |

The user installation lives in **%LOCALAPPDATA%\Programs\Madar Studio\10.7.0**. Shortcuts appear under **Start → Madar Studio 10.7.0**. Re-running with the same original ZIP can restore a missing shortcut. Conflicting installations and existing shortcuts are preserved. Installation proceeds one app at a time. If a later app fails or is cancelled, earlier apps remain available. If shortcut creation fails after extraction, fix the folder permissions and retry.

To remove an app, close it, back up any files you put inside its installation folder, then delete only that app folder and its shortcuts. To locate the shortcuts, press Win+R, type **shell:Programs** and open **Madar Studio 10.7.0**. Per-user settings outside the installation folder remain intact.

## Build and isolated checks

Run from the repository root in Windows PowerShell.

~~~powershell
.\tools\studio-installer\build.ps1 -Test
~~~

Place the three original release ZIPs together in **artifacts\studio1070\packages** or set `-PackagesRoot` to a directory containing them. The test uses an isolated folder for the installer source, installation and Start shortcuts. It makes no network requests or changes to Installed Apps. A passing run emits a verified archive inventory `studio-packages.json` with its adjacent SHA-256 file. The manager is a local build only. The build does not sign or publish it.
