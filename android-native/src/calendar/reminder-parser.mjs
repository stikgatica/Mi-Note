/* Detector conservador de recordatorios: nunca crea eventos por sí solo. */
const MONTHS={
 enero:1,ene:1,febrero:2,feb:2,marzo:3,mar:3,abril:4,abr:4,mayo:5,may:5,
 junio:6,jun:6,julio:7,jul:7,agosto:8,ago:8,septiembre:9,setiembre:9,sep:9,sept:9,
 octubre:10,oct:10,noviembre:11,nov:11,diciembre:12,dic:12
};
const MONTH_PATTERN='enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre|sept|ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic';
const pad=n=>String(n).padStart(2,'0');
const norm=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const real=(y,m,d)=>{const dt=new Date(y,m-1,d);return y>=2020&&y<=2100&&dt.getFullYear()===y&&dt.getMonth()===m-1&&dt.getDate()===d;};
const yearFor=(year,m,d,now)=>{
 if(year!=null)return year<100?year+2000:year;
 const thisYear=now.getFullYear();
 return new Date(thisYear,m-1,d)<new Date(thisYear,now.getMonth(),now.getDate())?thisYear+1:thisYear;
};
function dateFrom(match,d,m,y,now){
 const day=Number(d),month=Number(m),year=yearFor(y==null?null:Number(y),month,day,now);
 return real(year,month,day)?{date:year+'-'+pad(month)+'-'+pad(day),index:match.index,matched:match[0],yearExplicit:y!=null}:null;
}
// Normalización OCR 1-a-1 (conserva índices exactos) SOLO dentro de patrones de fecha/hora.
const fixDigits=s=>s.replace(/o/g,'0').replace(/[li]/g,'1');
function fixOcrDateTime(normalized){
 let out=normalized.replace(/(^|[^\p{L}\d])([0-2oli]?[0-9oli]):([0-5oli][0-9oli])(?=$|[^\p{L}\d])/gu,(full,pre,hh,mm)=>{
  if(!/\d/.test(hh+mm))return full;
  const fh=fixDigits(hh),fm=fixDigits(mm);
  const h=Number(fh),m=Number(fm);
  return h>=0&&h<=23&&m>=0&&m<=59?pre+fh+':'+fm:full;
 });
 out=out.replace(/(^|[^\p{L}\d])([0-3oli]?[0-9oli])([/.-])([01oli]?[0-9oli])(?:\3([0-9oli]{2,4}))?(?=$|[^\p{L}\d])/gu,(full,pre,dd,sep,mm,yy)=>{
  if(!/\d/.test(dd+mm+(yy||'')))return full;
  const fd=fixDigits(dd),fm=fixDigits(mm),fy=yy?fixDigits(yy):'';
  const d=Number(fd),m=Number(fm);
  if(d<1||d>31||m<1||m>12)return full;
  if(fy&&fy.length===4&&!/^20\d{2}$/.test(fy))return full;
  if(fy&&fy.length===3)return full;
  return pre+fd+sep+fm+(fy?sep+fy:'');
 });
 return out;
}
function to24h(hour,meridiem){
 const h=Number(hour);
 if(!meridiem)return h>=0&&h<=23?h:null;
 const m=meridiem.toLowerCase().replace(/[\s.]/g,'');
 if(m==='am'||m==='manana'){
  if(h<1||h>12)return null;
  return h===12?0:h;
 }
 if(m==='pm'||m==='tarde'||m==='noche'){
  if(h<1||h>12)return null;
  if(m==='noche'&&h===12)return 0;
  return h===12?12:h+12;
 }
 return h>=0&&h<=23?h:null;
}
const MERIDIEM='(?:a\\.?\\s*m\\.?|p\\.?\\s*m\\.?|de\\s+la\\s+(?:manana|tarde|noche))';
function parseMeridiemKind(raw){
 if(!raw)return '';
 const m=raw.toLowerCase().replace(/[\s.]/g,'');
 if(m==='am'||m.endsWith('manana'))return 'am';
 if(m==='pm'||m.endsWith('tarde'))return 'pm';
 if(m.endsWith('noche'))return 'noche';
 return '';
}
function extractTime(masked){
 // 1. Rangos horarios: "de 15 a 17 hrs", "14 a 16", "de 9 a 10:30", "15:00 - 17:00", "de 3 a 5 pm"
 const rangeExplicit=new RegExp(
  `\\b(?:(?:de|desde)\\s+)?([01]?\\d|2[0-3])(?:[:h.]([0-5]\\d))?\\s*(?:(${MERIDIEM})\\s*)?(?:hrs?|horas?|h)?\\s*(?:a|hasta|-)\\s*([01]?\\d|2[0-3])(?:[:h.]([0-5]\\d))?\\s*(?:(${MERIDIEM})|(hrs?|horas?|h))?(?=\\s|$|[,;.)\\]])`,
  'i'
 );
 let m=rangeExplicit.exec(masked);
 if(m){
  const full=m[0];
  const hasFrom=/^(?:de|desde)\s+/i.test(full);
  const hasColon=Boolean(m[2]||m[5]);
  const hasUnit=Boolean(m[3]||m[6]||m[7]);
  const isDash=/\s*-\s*/.test(full)&&!/\b(?:a|hasta)\b/i.test(full);
  // Evitar confundir restas simples "14 - 16" sin contexto horario ("de", ":", "hrs", "am/pm").
  if(!isDash||hasFrom||hasColon||hasUnit){
   const endMer=parseMeridiemKind(m[6]);
   let startMer=parseMeridiemKind(m[3]);
   if(!startMer&&endMer&&Number(m[1])<=12&&Number(m[4])<=12&&Number(m[1])<Number(m[4]))startMer=endMer;
   const h1=to24h(m[1],startMer),h2=to24h(m[4],endMer);
   if(h1!=null&&h2!=null){
    return {time:pad(h1)+':'+(m[2]||'00'),endTime:pad(h2)+':'+(m[5]||'00'),index:m.index,length:full.length};
   }
  }
 }
 // 2. Hora con AM/PM o franja coloquial ("3 pm", "10:30 am", "4 de la tarde", "9 de la mañana")
 const ampmRe=new RegExp(
  `\\b(?:a\\s+las?\\s+)?([01]?\\d)(?:[:h.]([0-5]\\d))?\\s*(${MERIDIEM})(?=\\s|$|[,;.)\\]])`,
  'i'
 );
 m=ampmRe.exec(masked);
 if(m){
  const h=to24h(m[1],parseMeridiemKind(m[3]));
  if(h!=null)return {time:pad(h)+':'+(m[2]||'00'),endTime:'',index:m.index,length:m[0].length};
 }
 // 3. "mediodía" / "medianoche"
 m=/\b(?:(?:al|a\s+la|a)\s+)?(mediodia|medianoche)\b/i.exec(masked);
 if(m){
  return {time:m[1].toLowerCase()==='mediodia'?'12:00':'00:00',endTime:'',index:m.index,length:m[0].length};
 }
 // 4. Formato 24h estándar ("15:30", "15h30", "a las 15", "a las 15 hrs")
 m=/\b(?:a\s+las?\s+)?([01]?\d|2[0-3])[:h.]([0-5]\d)(?:\s*(?:hrs?|horas?))?\b|\b(?:a\s+las?\s+)([01]?\d|2[0-3])(?:\s*(?:hrs?|horas?))?\b/.exec(masked);
 if(m){
  let time=pad(Number(m[1]??m[3]))+':'+(m[2]||'00'),endTime='',length=m[0].length;
  const trailing=masked.slice(m.index+m[0].length);
  const end=/^\s*(?:a|-|hasta)\s*(\d{1,2})(?:[:h.]([0-5]\d))?(?:\s*(?:hrs?|horas?))?\b/.exec(trailing);
  if(end&&Number(end[1])<24){
   endTime=pad(Number(end[1]))+':'+(end[2]||'00');
   length+=end[0].length;
  }
  return {time,endTime,index:m.index,length};
 }
 return null;
}
const RECURRENCE_RULES=[
 {freq:'DAILY',re:/\b(?:todos\s+los\s+dias|cada\s+dia|diariamente|diario|diaria)\b/},
 {freq:'WEEKLY',re:/\b(?:todos\s+los\s+(?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?)|cada\s+(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo|semana)|semanalmente|semanal)\b/},
 {freq:'MONTHLY',re:/\b(?:todos\s+los\s+meses|cada\s+mes|mensualmente|mensual)\b/}
];
function extractRecurrence(masked,original){
 for(const rule of RECURRENCE_RULES){
  const m=rule.re.exec(masked);
  if(m){
   const label=original.slice(m.index,m.index+m[0].length).trim();
   return {recurrence:{freq:rule.freq,label},index:m.index,length:m[0].length};
  }
 }
 return null;
}
function extractLocation(masked,original){
 // Plataformas virtuales / modalidad
 const virtualRe=/\b(?:(?:en|por|via)\s+)?(google\s+meet|microsoft\s+teams|zoom|teams|meet|online|en\s+linea|presencial)\b/;
 let m=virtualRe.exec(masked);
 if(m){
  const placeStart=m.index+m[0].lastIndexOf(m[1]);
  const location=original.slice(placeStart,placeStart+m[1].length).trim();
  return {location,index:m.index,length:m[0].length};
 }
 // Lugares con prefijo explícito ("Sala 4", "Oficina Central", "Colegio San Juan")
 const venueRe=/\b(?:en\s+(?:la\s+|el\s+)?)?((?:sala|oficina|colegio|escuela|liceo|clinica|hospital|auditorio|biblioteca|salon|consultorio|centro\s+medico)\s+[a-z0-9][a-z0-9\s.#-]{0,35}?)(?=\s*(?:[,;.\n]|$|\b(?:todos|cada|semanal|mensual|diario|diaria|a\s+las|de\s+\d|por\s+zoom|en\s+zoom)\b))/;
 m=venueRe.exec(masked);
 if(m){
  const placeStart=m.index+m[0].lastIndexOf(m[1]);
  const location=original.slice(placeStart,placeStart+m[1].length).replace(/[,;:\s-]+$/,'').trim();
  return {location,index:m.index,length:m[0].length};
 }
 return null;
}
export function parseReminder(text,now=new Date()){
 const original=String(text||'').trim().slice(0,4000);
 const normalized=fixOcrDateTime(norm(original));
 if(!normalized)return null;
 let found=null,match;
 const iso=/\b(20\d{2})[-/](0?[1-9]|1[0-2])[-/](0?[1-9]|[12]\d|3[01])\b/g;
 while((match=iso.exec(normalized))&&!found)found=dateFrom(match,match[3],match[2],match[1],now);
 if(!found){
  // Acepta DD/MM, DD-MM y DD.MM sin año; el separador previo al año es opcional.
  // Con año explícito exige el mismo separador que el usado entre día y mes.
  const numeric=/\b(0?[1-9]|[12]\d|3[01])([/.-])(0?[1-9]|1[0-2])(?:\2(20\d{2}|\d{2}))?\b(?![/.-]\d)/g;
  while((match=numeric.exec(normalized))&&!found)found=dateFrom(match,match[1],match[3],match[4],now);
 }
 if(!found){
  const named=new RegExp(`\\b(0?[1-9]|[12]\\d|3[01])\\s+(?:de\\s+)?(${MONTH_PATTERN})(?:\\.(?!\\w)|\\b)(?:\\s+(?:(?:de|del)\\s+)?(20\\d{2})\\b|\\s+(?:de|del)\\s+(\\d{2})\\b)?`,'g');
  while((match=named.exec(normalized))&&!found)found=dateFrom(match,match[1],MONTHS[match[2]],match[3]||match[4],now);
 }
 if(!found){
  const rel=/\b(pasado\s+manana|manana|hoy)\b/.exec(normalized);
  if(rel){
   const days=rel[1]==='hoy'?0:rel[1]==='manana'?1:2;
   const dt=new Date(now.getFullYear(),now.getMonth(),now.getDate()+days);
   found={date:dt.getFullYear()+'-'+pad(dt.getMonth()+1)+'-'+pad(dt.getDate()),index:rel.index,matched:rel[0],yearExplicit:false};
  }
 }
 if(!found)return null;
 const maskSpan=(str,start,len)=>str.slice(0,start)+' '.repeat(len)+str.slice(start+len);
 let masked=maskSpan(normalized,found.index,found.matched.length);
 const timeInfo=extractTime(masked);
 const time=timeInfo?timeInfo.time:'',endTime=timeInfo?timeInfo.endTime:'';
 if(timeInfo)masked=maskSpan(masked,timeInfo.index,timeInfo.length);
 const recInfo=extractRecurrence(masked,original);
 const recurrence=recInfo?recInfo.recurrence:null;
 if(recInfo)masked=maskSpan(masked,recInfo.index,recInfo.length);
 const locInfo=extractLocation(masked,original);
 const location=locInfo?locInfo.location:'';
 // El texto mostrado es editable: eliminar solo segmentos reconocidos.
 const chars=[...original];
 const erase=(start,length)=>{for(let i=start;i<start+length;i++)if(i>=0&&i<chars.length)chars[i]=' ';};
 erase(found.index,found.matched.length);
 if(timeInfo)erase(timeInfo.index,timeInfo.length);
 const canEraseExtra=(start,length)=>{
  const copy=[...chars];
  for(let i=start;i<start+length;i++)if(i>=0&&i<copy.length)copy[i]=' ';
  return /\p{L}/u.test(copy.join('').replace(/\b(?:recordatorio|recordar|importante|fecha importante|agendar|calendario|pendiente)\s*[:\-]?\s*/gi,' '));
 };
 if(recInfo&&canEraseExtra(recInfo.index,recInfo.length))erase(recInfo.index,recInfo.length);
 if(locInfo&&canEraseExtra(locInfo.index,locInfo.length))erase(locInfo.index,locInfo.length);
 const title=chars.join('').replace(/\b(?:recordatorio|recordar|importante|fecha importante|agendar|calendario|pendiente)\s*[:\-]?\s*/gi,' ')
  .replace(/[\r\n•]+/g,' ').replace(/\s{2,}/g,' ').replace(/^[,;:\s-]+|[,;:\s-]+$/g,'').slice(0,130).trim();
 return {title:title||'Recordatorio',date:found.date,time,endTime,allDay:!time,source:original,yearExplicit:found.yearExplicit,location,recurrence};
}
export function calendarDraftIsValid(draft){
 const {title,date,time,allDay}=draft||{};
 if(!String(title||'').trim()||!/^\d{4}-\d{2}-\d{2}$/.test(date||''))return false;
 const [y,m,d]=date.split('-').map(Number);
 return real(y,m,d)&&(!!allDay||/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time||''));
}
