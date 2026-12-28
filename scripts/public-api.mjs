import { readFileSync } from 'node:fs';
import { Project } from 'ts-morph';

// Use the same source aliases as the examples. Docs must also work before the first build.
export function publicApi() {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const project = new Project({ tsConfigFilePath: 'tsconfig.json', skipAddingFilesFromTsConfig: true });
  const { paths = {} } = project.getCompilerOptions();
  const entries = Object.entries(pkg.exports).map(([path, targets]) => {
    const name = pkg.name + path.slice(1);
    const [file] = paths[name] ?? [];
    if (!file) throw new Error(`Missing tsconfig source path for ${name}`);
    return { name, targets, source: project.addSourceFileAtPath(file) };
  });
  for (const name of Object.keys(paths)) {
    if ((name === pkg.name || name.startsWith(pkg.name + '/')) && !entries.some((e) => e.name === name)) {
      throw new Error(`Missing package export for ${name}`);
    }
  }
  return { entries, project };
}
