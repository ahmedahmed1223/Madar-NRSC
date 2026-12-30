# Madar Studio 10.6.1 user setup

Run **MadarStudioSetup-Windows-x64.exe** from a local fixed disk on Windows x64 with .NET Framework 4.8. Setup starts in Arabic. Choose **English** to change language, select one or more apps and click **Install selected**. No administrator rights, account credentials or background updater are needed. Setup never launches an application or configures a newsroom or output.

The download checkbox permits direct HTTPS downloads from the public GitHub release only after Install. To work offline, put the selected original ZIPs in the same folder as the installer and turn off downloads. Each file is verified against the exact embedded SHA-256 before extraction. A different ZIP, including an individually configured newsroom copy, fails verification. Move that ZIP elsewhere before retrying.

| App folder | Original release archive | Start shortcuts |
| --- | --- | --- |
| Playout | MadarPlayout-Windows-x64.zip | Madar Playout |
| Graphics | MadarGraphics-OGraf-Windows-x64.zip | Madar Graphics, Madar Studio OGraf |
| Prompter | MadarPrompter-Portable.zip | Madar Prompter |

The user installation lives in **%LOCALAPPDATA%\Programs\Madar Studio\10.6.1**. Shortcuts appear under **Start → Madar Studio 10.6.1**. Re-running with the same original ZIP can restore a missing shortcut. Conflicting installations and existing shortcuts are preserved. Installation proceeds one app at a time. If a later app fails or is cancelled, earlier apps remain available. If shortcut creation fails after extraction, fix the folder permissions and retry.

To remove an app, close it, back up any files you put inside its installation folder, then delete only that app folder and its shortcuts. To locate the shortcuts, press Win+R, type **shell:Programs** and open **Madar Studio 10.6.1**. Per-user settings outside the installation folder remain intact.

## Build and isolated checks

Run from the repository root in Windows PowerShell.

~~~powershell
.\tools\studio-installer\build.ps1 -Test
~~~

Place the three original release ZIPs together in **artifacts\studio1061\packages** or set `-PackagesRoot` to a directory containing them. The test uses an isolated folder for the installer source, installation and Start shortcuts. It makes no network requests. Distribute the EXE and its adjacent SHA-256 file under **artifacts\studio1061\installer**. The build does not sign or publish them.
