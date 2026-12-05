/* Mi Note X10: exportación RFC 5545 (.ics) local, sin dependencias externas.
 * Genera archivos .ics estándar para compartir o importar en cualquier calendario. */
const CRLF='\r\n';
const TIME_RE=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE=/^(\d{4})-(\d{2})-(\d{2})$/;
const VALID_FREQ=new Set(['DAILY','WEEKLY','MONTHLY']);

function pad(n){return String(n).padStart(2,'0');}

export function escapeIcsText(value){
 return String(value??'')
  .replace(/\\/g,'\\\\')
  .replace(/\r\n|\r|\n/g,'\\n')
  .replace(/;/g,'\\;')
  .replace(/,/g,'\\,');
}

function formatUtcStamp(now){
 const d=now instanceof Date&&!Number.isNaN(now.getTime())?now:new Date();
 return d.getUTCFullYear()+pad(d.getUTCMonth()+1)+pad(d.getUTCDate())+'T'+
  pad(d.getUTCHours())+pad(d.getUTCMinutes())+pad(d.getUTCSeconds())+'Z';
}

function parseYmd(dateStr){
 const m=DATE_RE.exec(String(dateStr||''));
 if(!m)return null;
 const y=Number(m[1]),mo=Number(m[2]),d=Number(m[3]);
 const dt=new Date(y,mo-1,d);
 if(dt.getFullYear()!==y||dt.getMonth()!==mo-1||dt.getDate()!==d)return null;
 return {y,mo,d};
}

function ymdCompact(y,mo,d){return String(y).padStart(4,'0')+pad(mo)+pad(d);}

function nextDayCompact(y,mo,d){
 const dt=new Date(y,mo-1,d+1);
 return ymdCompact(dt.getFullYear(),dt.getMonth()+1,dt.getDate());
}

function toMinutes(hhmm){
 const [h,m]=hhmm.split(':').map(Number);
 return h*60+m;
}

function computeEndDateTime(ymd,startTime,endTime){
 const startMin=toMinutes(startTime);
 if(TIME_RE.test(endTime||'')&&toMinutes(endTime)>startMin){
  const [eh,em]=endTime.split(':').map(Number);
  return ymdCompact(ymd.y,ymd.mo,ymd.d)+'T'+pad(eh)+pad(em)+'00';
 }
 const endDate=new Date(ymd.y,ymd.mo-1,ymd.d,Math.floor(startMin/60),startMin%60+60,0);
 return ymdCompact(endDate.getFullYear(),endDate.getMonth()+1,endDate.getDate())+'T'+
  pad(endDate.getHours())+pad(endDate.getMinutes())+'00';
}

function buildUid(ev,rawId){
 const base=String(rawId||`${ev.date}|${ev.time||'allday'}|${ev.title||''}`);
 let hash=2166136261;
 for(let i=0;i<base.length;i++){
  hash^=base.charCodeAt(i);
  hash=Math.imul(hash,16777619);
 }
 const hex=(hash>>>0).toString(16).padStart(8,'0');
 const cleanDate=String(ev.date||'').replace(/-/g,'');
 return `minote-${cleanDate}-${hex}@minotex10.local`;
}

function unwrapEvent(item){
 if(!item||typeof item!=='object')return {ev:null,id:''};
 if(item.event&&typeof item.event==='object')return {ev:item.event,id:item.id||''};
 return {ev:item,id:item.id||''};
}

export function buildIcsEvent(item,now=new Date()){
 const {ev,id}=unwrapEvent(item);
 if(!ev)return '';
 const title=String(ev.title||'').trim();
 const ymd=parseYmd(ev.date);
 if(!title||!ymd)return '';
 const hasTime=!ev.allDay&&TIME_RE.test(ev.time||'');
 const lines=[
  'BEGIN:VEVENT',
  `UID:${buildUid(ev,id)}`,
  `DTSTAMP:${formatUtcStamp(now)}`
 ];
 if(hasTime){
  const [sh,sm]=ev.time.split(':').map(Number);
  lines.push(`DTSTART:${ymdCompact(ymd.y,ymd.mo,ymd.d)}T${pad(sh)}${pad(sm)}00`);
  lines.push(`DTEND:${computeEndDateTime(ymd,ev.time,ev.endTime)}`);
 }else{
  lines.push(`DTSTART;VALUE=DATE:${ymdCompact(ymd.y,ymd.mo,ymd.d)}`);
  lines.push(`DTEND;VALUE=DATE:${nextDayCompact(ymd.y,ymd.mo,ymd.d)}`);
 }
 lines.push(`SUMMARY:${escapeIcsText(title)}`);
 const location=String(ev.location||'').trim();
 if(location)lines.push(`LOCATION:${escapeIcsText(location)}`);
 const description=String(ev.description||'').trim();
 if(description)lines.push(`DESCRIPTION:${escapeIcsText(description)}`);
 const freq=ev.recurrence?.freq;
 if(typeof freq==='string'&&VALID_FREQ.has(freq.toUpperCase())){
  lines.push(`RRULE:FREQ=${freq.toUpperCase()}`);
 }
 lines.push('END:VEVENT');
 return lines.join(CRLF);
}

export function buildIcsCalendar(items,{calName='Mi Note X10 Agenda',now=new Date()}={}){
 const list=Array.isArray(items)?items:(items?[items]:[]);
 const header=[
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Mi Note X10//Agenda Pro//ES',
  'CALSCALE:GREGORIAN',
  `X-WR-CALNAME:${escapeIcsText(calName||'Mi Note X10 Agenda')}`
 ];
 const body=[];
 for(const item of list){
  const block=buildIcsEvent(item,now);
  if(block)body.push(block);
 }
 return [...header,...body,'END:VCALENDAR',''].join(CRLF);
}
