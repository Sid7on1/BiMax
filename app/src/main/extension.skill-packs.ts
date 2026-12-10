import fs from 'node:fs';
import path from 'node:path';

export function readLocalSkillPack(root: string): Map<string, Buffer> {
  const result = new Map<string, Buffer>();
  let total = 0;
  const walk = (folder: string, prefix: string, depth: number) => {
    if (depth > 6) throw new Error('This skill folder has too many nested directories.');
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.DS_Store') continue;
      if (entry.name.startsWith('.') || !/^[\w .@()+,-]+$/.test(entry.name)) throw new Error('The skill contains an unsupported file name.');
      const absolute = path.join(folder, entry.name);
      const relative = prefix + entry.name;
      if (entry.isDirectory()) walk(absolute, relative + '/', depth + 1);
      else {
        const fd = fs.openSync(absolute, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        try {
          const stat = fs.fstatSync(fd);
          if (!stat.isFile() || stat.size > 512 * 1024 || total + stat.size > 3 * 1024 * 1024 || result.size >= 80) {
            throw new Error('Skill imports support regular files, up to 80 files and 3 MB.');
          }
          const buffer = Buffer.alloc(stat.size);
          if (fs.readSync(fd, buffer) !== stat.size || fs.fstatSync(fd).mtimeMs !== stat.mtimeMs) throw new Error('A skill file changed while it was being read.');
          total += stat.size;
          result.set(relative, buffer);
        } finally { fs.closeSync(fd); }
      }
    }
  };
  if (!fs.lstatSync(root).isDirectory()) throw new Error('Choose a regular skill folder.');
  walk(root, '', 0);
  return result;
}
