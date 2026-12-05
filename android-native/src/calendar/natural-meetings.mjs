/* V0.61: agendas naturales con título, fecha y hora en renglones separados.
 * Solo construye propuestas; no crea ni modifica eventos de Calendar.
 */
import {autoReminderCandidate,reminderKey} from './reminder-auto.mjs';
import {parseReminder,calendarDraftIsValid} from './reminder-parser.mjs';
const MONTHS_RE='enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre|sept|ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic';
const DATE=new RegExp(`(?:\\b20\\d{2}[-/]\\d{1,2}[-/]\\d{1,2}\\b|\\b[0-3oOlI]?[0-9oOlI]\\s*[/.-]\\s*[01oOlI]?[0-9oOlI](?:\\s*[/.-]\\s*(?:20\\d{2}|\\d{2}))?\\b|\\b\\d{1,2}\\s+(?:de\\s+)?(?:${MONTHS_RE})(?:\\.(?!\\w)|\\b))`,'i');
const TIME=/(?:\b(?:[01oOlI]?\d|2[0-3oOlI])\s*[:h.]\s*[0-5oOlI][0-9oOlI]\b|\b(?:a\s+las?\s+)?[01]?\d(?::[0-5]\d)?\s*(?:a\.?\s*m\.?|p\.?\s*m\.?|de\s+la\s+(?:ma[nñ]ana|tarde|noche))(?=\s|$|[,;.])|\b(?:de\s+)?(?:[01]?\d|2[0-3])\s+(?:a|hasta)\s+(?:[01]?\d|2[0-3])(?::[0-5]\d)?(?:\s*(?:hrs?|horas?|h|am|pm))?\b|\b(?:mediod[ií]a|medianoche)\b)/i;
const SIGNAL=/\b(reuni[oó]n|reun[ií]on|acto|taller|apoderad[oa]s?|actividad|cita|consejo|entrevista|capacitaci[oó]n|control m[eé]dico|consulta m[eé]dica|ceremonia|audiencia|entregar|entrega|vencimiento|plazo|tr[aá]mite|turno|matr[ií]cula|inscripci[oó]n|aniversario|recordatorio|recordar)\b/i;
const MATH=/\b(ejercicio|resuelve|resolver|ecuaci[oó]n|fracci[oó]n|tri[aá]ngulo|cuadrado|per[ií]metro|probabilidad|calcular|matem[aá]tica)\b|[=×÷∑√≠≤≥±]/i;
const tidy=s=>String(s||'').replace(/(\d)\s*[/.-]\s*(\d)/g,'$1/$2')
 .replace(/(\d)\s*[:h]\s*([0-5oOlI][0-9oOlI])\b/gi,'$1:$2')
 .replace(/^[•\-–]\s*/,'').trim();
const hasDigit=s=>/\d/.test(s);
const hasDate=s=>DATE.test(s)&&hasDigit(s);
const hasTime=s=>TIME.test(s)&&(hasDigit(s)||/\b(?:mediod[ií]a|medianoche)\b/i.test(s));
function rowKind(s){
 if(SIGNAL.test(s)&&!MATH.test(s))return 'title';
 if(hasDate(s)||hasTime(s))return 'data';
 return 'other';
}
// Una fecha en su propio renglón seguida inmediatamente de una hora es
// indicio suficiente para mostrar una sugerencia SIN título, nunca para
// guardar un evento automáticamente. No admitir números u operaciones sueltas.
const DATE_ROW=new RegExp(`^(?:20\\d{2}[-/](?:0?[1-9]|1[0-2])[-/](?:0?[1-9]|[12]\\d|3[01])|(?:[0-3oOlI]?[0-9oOlI])[/.-](?:[01oOlI]?[0-9oOlI])(?:[/.-](?:20\\d{2}|\\d{2}))?|(?:0?[1-9]|[12]\\d|3[01])\\s+(?:de\\s+)?(?:${MONTHS_RE})\\.?(?:\\s+(?:(?:de|del)\\s+)?(?:20\\d{2}|\\d{2}))?)$`,'i');
const TIME_ROW=/^(?:(?:(?:a\s+las?)\s+)?(?:[01oOlI]?\d|2[0-3oOlI])[:h.]([0-5oOlI][0-9oOlI])(?:\s*(?:h|hr|hrs|horas|a\.?\s*m\.?|p\.?\s*m\.?))?|(?:a\s+las?\s+)?[01]?\d(?::[0-5]\d)?\s*(?:a\.?\s*m\.?|p\.?\s*m\.?|de\s+la\s+(?:ma[nñ]ana|tarde|noche))|(?:de\s+)?(?:[01]?\d|2[0-3])(?::[0-5]\d)?\s*(?:a|hasta|-)\s*(?:[01]?\d|2[0-3])(?::[0-5]\d)?(?:\s*(?:h|hr|hrs|horas|a\.?\s*m\.?|p\.?\s*m\.?))?|(?:(?:al|a\s+la|a)\s+)?(?:mediod[ií]a|medianoche))$/i;
const POSSIBLE_TITLE=/^[\p{L}\sÁÉÍÓÚÑáéíóúñ.,-]{3,65}$/u;
const OCR_GARBLED=/^(?:taler|tqler|reunon|reunio|apoderao)$|q(?!u)/i;
const STOP_TITLE=/^(?:fecha|d[ií]a|hoy|ma[nñ]ana|pasado\s+ma[nñ]ana|pendiente|hora|horas|horario|recordatorio|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre|ene|feb|mar|abr|may|jun|jul|ago|sep|sept|oct|nov|dic)\.?$/i;
function isFreeTitle(s){
 if(!s||MATH.test(s)||hasDate(s)||hasTime(s)||SIGNAL.test(s))return false;
 if(OCR_GARBLED.test(s)||STOP_TITLE.test(s))return false;
 return (s.match(/\p{L}/gu)||[]).length>=3&&POSSIBLE_TITLE.test(s);
}

const key=e=>reminderKey(e);
export function extractNaturalMeetings(text,{now=new Date(),regionId=''}={}){
 const lines=String(text||'').split(/[\r\n]+/).map(tidy).filter(Boolean).slice(0,65);
 if(!lines.length)return [];
 const out=[],keys=new Set();
 let pending=null,orphan=[],entryIndex=0;
 function add(source){
  const event=autoReminderCandidate(source,{now});
  if(!event)return;
  const fingerprint=key(event);
  if(!fingerprint||keys.has(fingerprint))return;
  keys.add(fingerprint);
  out.push({...event,source,needsReview:!event.yearExplicit,
   regionId:regionId?regionId+'-item-'+entryIndex++:'line-'+entryIndex++});
 }
 function flush(){
  if(pending){
   const combined=pending.parts.join(' ');
   if(pending.date)add(combined);
  }
  pending=null;
 }
 for(const line of lines){
  const kind=rowKind(line);
  if(kind==='title'){
   flush();
   pending={parts:[line],date:hasDate(line),time:hasTime(line),remaining:3};
   if(!pending.date&&orphan.length){
    const mostRecent=orphan.slice(-2);
    if(mostRecent.some(x=>hasDate(x))){
     pending.parts.push(...mostRecent);pending.date=true;
     pending.time=mostRecent.some(x=>hasTime(x));
    }
    orphan=[];
   }
   continue;
  }
  if(kind==='data'){
   if(pending&&pending.remaining>0){
    pending.parts.push(line);pending.date ||= hasDate(line);pending.time ||= hasTime(line);
    pending.remaining--;
    // If all parts are there, wait one more line only when incomplete.
    if(pending.date&&pending.time)flush();
   }else orphan.push(line);
   continue;
  }
  // A neutral heading or paragraph breaks the association.
  flush();orphan=[];
 }
 flush();
 // Nombre + fecha + hora en renglones consecutivos sin exigir palabra clave en SIGNAL.
 for(let i=0;i<lines.length-1;i++){
  const l0=lines[i],l1=lines[i+1],l2=lines[i+2]||'';
  if(MATH.test(l0)||MATH.test(l1))continue;
  if(i>0&&MATH.test(lines[i-1]))continue;
  if(isFreeTitle(l0)){
   if(hasDate(l1)&&hasTime(l1)&&!(l2&&MATH.test(l2))){
    add(l0+' '+l1);
    i+=1;
    continue;
   }
   if(DATE_ROW.test(l1)&&hasDigit(l1)&&l2&&TIME_ROW.test(l2)&&!MATH.test(l2)&&!(lines[i+3]&&MATH.test(lines[i+3]))){
    add(l0+' '+l1+' '+l2);
    i+=2;
    continue;
   }
  }
  // Nombre + fecha en renglón 1, hora en renglón 2 (e.g. "Juan 15/12\n18:00")
  if(!SIGNAL.test(l0)&&hasDate(l0)&&!hasTime(l0)&&TIME_ROW.test(l1)&&!(l2&&MATH.test(l2))){
   const parsedCheck=parseReminder(l0+' '+l1,now);
   if(parsedCheck&&!OCR_GARBLED.test(parsedCheck.title))add(l0+' '+l1);
  }
 }
 // Un título puede fallar en ML Kit aunque los dos renglones numéricos
 // sean legibles: sugerir "Recordatorio por revisar", con título obligatorio.
 // Cada pareja se limita a renglones consecutivos dentro de la misma región.
 for(let i=0;i<lines.length-1;i++){
  const dateLine=lines[i],timeLine=lines[i+1];
  if(!DATE_ROW.test(dateLine)||!hasDigit(dateLine)||!TIME_ROW.test(timeLine)||
     MATH.test(dateLine)||MATH.test(timeLine))continue;
  const before=lines[i-1]||'',after=lines[i+2]||'';
  if((before&&MATH.test(before))||(after&&MATH.test(after)))continue;
  const parsed=parseReminder(dateLine+' '+timeLine,now);
  if(!parsed?.time||!calendarDraftIsValid(parsed))continue;
  // Si existe un evento confirmado con la misma pareja de fecha/hora,
  // no generar otro genérico. Un solo par fecha/hora basta para la revisión.
  if(out.some(e=>e.date===parsed.date&&e.time===parsed.time))continue;
  const context=POSSIBLE_TITLE.test(before)&&!hasDate(before)&&!hasTime(before)?before:'';
  const source=(context?context+'\n':'')+dateLine+'\n'+timeLine;
  const proposal={...parsed,title:'Recordatorio por revisar',source,
   needsReview:true,needsTitle:true,confidence:'date-time-only',
   regionId:regionId?regionId+'-item-'+entryIndex++:'line-'+entryIndex++};
  const fingerprint=key(proposal);
  if(!fingerprint||keys.has(fingerprint))continue;
  keys.add(fingerprint);out.push(proposal);
 }
 // Caso típico en una sola línea, también funciona con nombre + fecha + hora.
 for(const line of lines){
  if((SIGNAL.test(line)||hasTime(line))&&hasDate(line)&&!MATH.test(line))add(line);
 }
 return out.slice(0,25);
}
