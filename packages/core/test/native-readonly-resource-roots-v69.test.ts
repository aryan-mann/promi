// UNRUN. Copy to packages/core/test/. Catalog unit evidence, NOT full-app evidence.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { NativeSkillCatalog } from '../src/core/prompts/skills.js';
import { NativePromptTemplateCatalog } from '../src/core/prompts/prompt-templates.js';
import { ResourceBoundaryPins, discoverResources } from '../src/core/chats/resource-files.js';

it('keeps optional shared-root escapes diagnostic-only and allows contained root links', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'promi-readonly-catalog-v69-')));
  try {
    const agents = join(root, 'S'), external = join(root, 'external');
    mkdirSync(agents, { mode: 0o700 });
    for (const base of [external, join(agents, 'marketplace')]) {
      mkdirSync(join(base, 'skills', 'v69-shared'), { recursive: true, mode: 0o700 });
      mkdirSync(join(base, 'prompts'), { recursive: true, mode: 0o700 });
      writeFileSync(join(base, 'skills', 'v69-shared', 'SKILL.md'), '---\nname: v69-shared\ndescription: Shared resource\n---\nDATA\n');
      writeFileSync(join(base, 'prompts', 'v69-template.md'), 'TEMPLATE $1\n');
    }
    const links = [join(agents, 'skills'), join(agents, 'prompts')];
    for (const [index, kind] of ['skills', 'prompts'].entries()) symlinkSync(join(external, kind), links[index]!);
    const make = () => ({
      skills: new NativeSkillCatalog(join(root, 'private-skills'), { sharedSkillsDir: links[0], sharedSkillsBoundary: agents }),
      templates: new NativePromptTemplateCatalog({ profileRoots: [{ path: join(root, 'private-prompts') }], sharedRoots: [{ path: links[1]!, boundary: agents }] }),
    });
    let catalogs = make();
    try {
      expect(catalogs.skills.snapshot()).toEqual([]);
      expect(catalogs.templates.snapshot()).toEqual([]);
      const diagnostics: { path:string; message:string }[] = [];
      expect(discoverResources(new ResourceBoundaryPins().roots([{path:links[0]!,boundary:agents}]),'skill',diagnostics)).toEqual([]);
      expect(diagnostics).toEqual([expect.objectContaining({ message: expect.stringContaining('escapes its configured boundary') })]);
      expect(catalogs.templates.diagnostics()).toEqual([expect.objectContaining({message:expect.stringContaining('escapes its configured boundary')})]);
      expect(() => catalogs.skills.expand('v69-shared')).toThrow('unavailable');
      expect(() => catalogs.templates.expand('v69-template')).toThrow('unavailable');
    } finally { catalogs.skills.close(); catalogs.templates.close(); }
    for (const [index, kind] of ['skills', 'prompts'].entries()) {
      rmSync(links[index]!); symlinkSync(join(agents, 'marketplace', kind), links[index]!);
    }
    catalogs = make();
    try {
      expect(catalogs.skills.snapshot()).toEqual([expect.objectContaining({ id: 'v69-shared', source: 'shared' })]);
      expect(catalogs.templates.snapshot()).toEqual([expect.objectContaining({ name: 'v69-template', source: 'shared' })]);
      expect(catalogs.skills.expand('v69-shared').text).toContain('DATA');
      expect(catalogs.templates.expand('v69-template', 'argument').text).toContain('TEMPLATE argument');
    } finally { catalogs.skills.close(); catalogs.templates.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
