import approved from '../../tools/studio-installer/catalogs/10.11.1.json' with { type: 'json' };

// Web-only patches keep the last reviewed catalog. Never construct an
// installer URL from the running web version or an unverified latest tag.
function archive(app: string) {
  const entry = approved.packages.find(item => item.app === app);
  if (!entry) throw Error('Missing Studio package: ' + app);
  return entry;
}
export const studioArchives = { Playout: archive('Playout'), Graphics: archive('Graphics'), Prompter: archive('Prompter') };
const base = 'https://github.com/ahmedahmed1223/Madar-NRSC/releases/download/v';
export const studioVersion = studioArchives.Playout.version;
export const studioRelease = base + studioVersion + '/';
export const studioInstaller = studioRelease + 'MadarStudioSetup-Windows-x64.exe';
export const playoutDownload = studioArchives.Playout.url;
export const previousStudioVersion = '10.7.0';
export const previousStudioRelease = base + previousStudioVersion + '/';
