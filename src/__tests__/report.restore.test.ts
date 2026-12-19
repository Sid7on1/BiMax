import {mkdtempSync,realpathSync,rmSync,writeFileSync,symlinkSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ReportRestore} from '../context/report.restore';
import {archiveOutput} from '../context/output.archive';
import {hashFileText} from '../memory/file-state-cache';
import type {Message} from '../core/llm.provider';

test('historical reads are bounded, scoped to the original request and revoked by a revision or link change', async()=>{
  const root = realpathSync(mkdtempSync(join(tmpdir(),'report-restore-')));
  try {
    const file = join(root,'example.ts');
    const text = 'export const uniqueReportValue = true;';
    writeFileSync(file,text);
    const raw = '<untrusted source="file: example.ts">\n'+text+'\n</untrusted>';
    const digest = hashFileText(raw);
    expect(archiveOutput(raw)?.sha256).toBe(digest);
    const request:Message={role:'user',content:'Compare these files'};
    const args=JSON.stringify({path:'example.ts'});
    const call:Message = {role:'assistant',tool_calls:[{id:'observation',type:'function',function:{name:'ReadFileTool',arguments:args}}]};
    const brief:Message={role:'tool',tool_call_id:'observation',content:'brief'};
    const history=[request,call,brief];
    const restore=new ReportRestore();
    restore.bind(request,args,[brief],[{file,hash:hashFileText(text),text,resultHash:digest}],digest,'Historical excerpts only.\n');
    const project=(messages=history)=>restore.project(messages,root,1024,512);
    const final=await project();
    expect(final[2].content).toBe('Historical excerpts only.\n'+raw);
    expect(brief.content).toBe('brief');
    expect(await restore.project(history,root,10,512)).toBe(history);
    expect(await restore.project(history,root,1024,1)).toBe(history);
    for(const other of [[{...request},call,brief],[request,call,{...brief}],[request,call,brief,call]]) {
      expect(await project(other)).toBe(other);
    }
    expect(await restore.project(history,join(root,'other'),1024,512)).toBe(history);
    writeFileSync(file,text+' // changed');
    expect(await project()).toBe(history);
    unlinkSync(file);
    writeFileSync(join(root,'linked'),text);
    symlinkSync('linked',file);
    expect(await project()).toBe(history);
  } finally {rmSync(root,{recursive:true,force:true});}
});
