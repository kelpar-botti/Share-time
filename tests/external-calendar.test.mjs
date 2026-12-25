import assert from "node:assert/strict";
import { test } from "node:test";
import { schoolBlocks, googleBlocks, calendarBounds, importCalendar, GOOGLE, SCHOOL } from "../src/lib/external-calendar.mjs";
const now = Date.parse("2027-01-02T00:00:00+09:00");
const lesson = { date:"2027-01-04", startTime:"16:00", endTime:"16:50", course:"mt_road", period:7 };
const official = {source:"confirmed-list", observedAt:new Date(now).toISOString(), lessons:[lesson], count:1};
function database(){
  const rows = new Map();
  const doc = path => ({path, id:path.split("/").at(-1),data:()=>rows.get(path)});
  const db = {
    collection:name=>({doc:id=>doc(name+"/"+id),where:(field,op,value)=>({docs:[...rows].filter(([path,row])=>path.startsWith(name+"/") && row[field]===value).map(([path])=>doc(path))})}),
    runTransaction:cb=>cb({
      get:ref=>ref,
      set:(ref,row)=>rows.set(ref.path,row),
      update:(ref,values)=>rows.set(ref.path,{...rows.get(ref.path),...values}),
      create:(ref,row)=>{assert.equal(rows.has(ref.path),false);rows.set(ref.path,row);},
    }),
  };
  return {rows, ingest:(blocks,time=now,options={})=>importCalendar({db,provider:SCHOOL,blocks,owner:"owner@example.test",observedAt:time,...options})};
}
test("school feed accepts complete fresh confirmations only and strips extraneous fields",()=>{
  assert.deepEqual(schoolBlocks({...official, lessons:[{...lesson,student:"redacted"}]},now),[lesson]);
  for(const bad of [{count:2},{lessons:[],count:0},{source:"vacancies"},{observedAt:new Date(now-900000).toISOString()},
    {lessons:[{...lesson,course:"unknown"}]}, {lessons:[{...lesson,endTime:"17:00"}]}, {lessons:[lesson,lesson],count:2}])
    assert.throws(()=>schoolBlocks({...official,...bad},now));
});
test("only missing school items are withdrawn after two distinct complete readings",async()=>{
  const {rows,ingest}=database();
  rows.set("bookings/manual",{status:"approved",source:"owner",...lesson});
  assert.equal((await ingest([lesson],now,{dryRun:true})).added,1);
  assert.equal(rows.size,1);
  assert.equal((await ingest([lesson])).added,1);
  assert.equal((await ingest([lesson])).added,0);
  const moved={...lesson,date:"2027-01-05"};
  const first=await ingest([moved],now+1000);
  assert.equal(first.pending,1);assert.equal(first.added,1);
  assert.equal((await ingest([moved],now+1100)).removed,0);
  assert.equal((await ingest([moved],now+62000)).removed,1);
  assert.equal(rows.get("bookings/manual").status,"approved");
  const imported=[...rows.values()].filter(b=>b.syncProvider===SCHOOL);
  assert.equal(imported.filter(b=>b.status==="approved").length,1);
  assert.ok(imported.every(b=>b.titlePublic===false));
  await assert.rejects(ingest([lesson],now),/Stale/);
});
test("Google uses primary availability only, splits at JST midnight and rejects partial responses", async()=>{
  const {start,end}=calendarBounds(now);
  const data={timeMin:new Date(start).toISOString(),timeMax:new Date(end).toISOString(),calendars:{primary:{
    busy:[{start:"2027-01-02T23:30:10+09:00",end:"2027-01-03T00:20:20+09:00",summary:"private"}]}}};
  const blocks=googleBlocks(data,now);
  assert.deepEqual(blocks,[{date:"2027-01-02",startTime:"23:30",endTime:"00:00"},{date:"2027-01-03",startTime:"00:00",endTime:"00:21"}]);
  assert.throws(()=>googleBlocks({...data,timeMin:"bad"},now));
  assert.throws(()=>googleBlocks({...data,calendars:{primary:{busy:[],errors:[{}]}}},now));
  const {ingest}=database();
  await ingest([lesson]);
  assert.equal((await ingest(blocks,now,{provider:GOOGLE})).added,2);
  assert.equal((await ingest([],now+1,{provider:GOOGLE,disconnect:true})).removed,2);
  assert.equal((await ingest([lesson],now+2)).added,0);
});
