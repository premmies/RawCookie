import { cp, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export async function extensionFixture(name, origins) {
  const directory = resolve('.artifacts', name);
  await mkdir(directory, { recursive: true });
  for (const file of ['popup.html', 'popup.js', 'popup.css', 'cookie-utils.js', 'cookie-classifier.js',
    'background.js', 'live-core.js', 'cookie-versions.js', 'review-signals.js', 'review-ui.js', 'action-observer.js', 'map-model.js', 'map.html', 'map.js', 'map.css']) {
    await copyFile(resolve(file), resolve(directory, file));
  }
  await cp(resolve('vendor'), resolve(directory, 'vendor'), { recursive: true });
  const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
  if (origins) manifest.host_permissions = origins;
  await writeFile(resolve(directory, 'manifest.json'), JSON.stringify(manifest));
  return directory;
}
