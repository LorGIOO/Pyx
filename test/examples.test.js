// The example projects of the installer: .gitignore left every .pltx out of
// the repository, and the published installers carried them without documents.
import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

describe.each(['ejemplos', 'examples'])('src-tauri/resources/%s', (set) => {
  const dir = join('src-tauri', 'resources', set);
  const projects = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  it.each(projects)('%s has its document', (name) => {
    expect(readdirSync(join(dir, name), { recursive: true }).filter((f) => f.endsWith('.pltx'))).not.toHaveLength(0);
  });
});
