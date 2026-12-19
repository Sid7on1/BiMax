/// <reference path="../renderer/src/global.d.ts" />
import { buffers, resetEditorBuffers, saveEditorBuffer } from '../renderer/src/editor.buffers';

test('a partial preview cannot save, and an in-flight save preserves newer typing across projects', async () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'window');
  let finish!: () => void;
  const write = jest.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { bimax: { files: { write } } } });
  let draft = 'first';
  const state = { sliceDoc: () => draft } as unknown as import('@codemirror/state').EditorState;
  try {
    resetEditorBuffers('/one');
    buffers.set('file', { state, savedDoc: 'base', truncated: true });
    expect(await saveEditorBuffer('file')).toBe(false);
    expect(write).not.toHaveBeenCalled();
    buffers.set('file', { state, savedDoc: 'base' });
    const saving = saveEditorBuffer('file');
    draft = 'newer';
    finish();
    expect(await saving).toBe(false);
    expect(write).toHaveBeenCalledWith('file', 'first', 'base', '/one');
    expect(resetEditorBuffers('/two')).toEqual([]);
    expect(buffers.has('file')).toBe(false);
    expect(resetEditorBuffers('/one')).toEqual(['file']);
    expect(buffers.get('file')?.state.sliceDoc()).toBe('newer');
    expect(buffers.get('file')?.savedDoc).toBe('first');
  } finally {
    buffers.clear();
    if (prior) Object.defineProperty(globalThis, 'window', prior);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
