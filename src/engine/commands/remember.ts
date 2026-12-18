import { globalCommandRegistry } from './registry';
import { globalProjectMemory } from '../../memory/project.memory';

globalCommandRegistry.register({
  name: '/remember',
  description: 'Save a project note, replace one with --replace ID <fact>, or remove one with --forget ID',
  category: 'Session & Context',
  execute: async (args) => {
    const replace = args[0] === '--replace';
    const forget = args[0] === '--forget';
    const content = args.slice(replace ? 2 : 0).join(' ').trim();
    if (forget ? args.length !== 2 : !content) {
      return { type: 'message', level: 'error', content: 'Usage: /remember <fact>, /remember --replace ID <fact>, or /remember --forget ID' };
    }
    if (forget) {
      const removed = await globalProjectMemory.forget(args[1]);
      return removed
        ? { type: 'message', level: 'success', content: 'Removed the project note.' }
        : { type: 'message', level: 'error', content: 'No current project note matches that ID.' };
    }
    const id = await globalProjectMemory.remember(content, 'note', ['manual'], {
      source: 'manual', supersedes: replace ? args[1] : undefined,
    });
    return { type: 'message', level: 'success', content: `Remembered ${content} (${id})` };
  },
});
