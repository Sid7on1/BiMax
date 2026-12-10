import { isQuickThread, type ThreadSummary } from '../../shared/threads';
import { readDraft } from './composer.model';

export function projectChats(threads: readonly ThreadSummary[], project: string): ThreadSummary[] {
  return threads.filter(thread => thread.root === project && !isQuickThread(thread));
}

export function projectChatTitle(chat: ThreadSummary): string {
  const folder = chat.root.split('/').filter(Boolean).at(-1) ?? '';
  return chat.title === `New thread in ${folder}` ? 'New chat' : chat.title;
}

export function hasProjectDraft(chat: Pick<ThreadSummary, 'root' | 'id'>): boolean {
  const { text, inputId } = readDraft(`${chat.root}#${chat.id}`);
  return Boolean(text || inputId);
}
