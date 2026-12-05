/* Mi Note agenda inteligente: reconocimiento local y revisión antes de abrir Calendar.
 * Nunca crea eventos automáticamente; la persona confirma en Calendar Android. */
import {registerPlugin} from '@capacitor/core';
import {parseReminder,calendarDraftIsValid} from './reminder-parser.mjs';
import {autoReminderCandidate,reminderKey,createReminderLedger} from './reminder-auto.mjs';
import {recognizeImportedPage,extractImportedReminders} from './import-reminders.mjs';
import {incrementalStrokes,createIncrementalCursor} from './incremental-ink.mjs';
import {toReadingPaths} from '../ink-orientation.mjs';
import {createAgendaInbox,sortAgendaChronologically,detectScheduleConflicts} from './agenda-inbox.mjs';
import {buildIcsCalendar} from './ics-export.mjs';
import './calendar-ui.css';
const bridge=registerPlugin('MiNoteCalendar');
const $=id=>document.getElementById(id);
const snapshot=()=>window.MiNoteMathBridge?.snapshot?.();
const shell=$('mobileMoreDialog');
const buttons=shell?.querySelector('.mobile-actions-list');
if(!buttons)throw Error('La agenda inteligente necesita el menú de Mi Note.');
const menuButton=document.createElement('button');
menuButton.id='miNoteCalendarMenu';menuButton.type='button';
menuButton.textContent='▦ Recordatorios y Google Calendar';
buttons.append(menuButton);
const inboxButton=document.createElement('button');inboxButton.id='miNoteCalendarInboxOpen';
inboxButton.type='button';inboxButton.textContent='▤ Compromisos por revisar (0)';
buttons.append(inboxButton);
const dialog=document.createElement('dialog');
dialog.id='miNoteCalendarDialog';dialog.className='dialog minote-calendar-dialog';
dialog.setAttribute('aria-labelledby','miNoteCalendarTitle');
dialog.innerHTML=[
 '<div class="dialog-head"><h2 id="miNoteCalendarTitle">Recordatorios y Calendar</h2>',
 '<button type="button" class="icon-btn" id="miNoteCalendarClose" aria-label="Cerrar">✕</button></div>',
 '<p class="minote-calendar-explain">Reconozca sus notas de forma privada y revise las fechas antes de preparar el evento. Mi Note nunca guarda eventos sin su autorización.</p>',
 '<div class="minote-calendar-row"><button type="button" id="miNoteCalendarScan">Reconocer escritura de esta hoja</button>',
 '<button type="button" id="miNoteCalendarDownload">Descargar modelo español</button></div>',
 '<label class="minote-calendar-opt"><input id="miNoteCalendarAuto" type="checkbox"> Detectar compromisos y guardarlos en la bandeja de revisión (opcional)</label>',
 '<p class="minote-calendar-hint">El reconocimiento usa ML Kit en el celular. La primera descarga del modelo necesita internet; después funciona sin conexión. La tinta no se envía a Google Calendar.</p>',
 '<label class="field">Texto reconocido (puede corregirlo)<textarea id="miNoteCalendarText" rows="4" placeholder="Ej. Reunión Consejo Escolar, 25 de noviembre 15:30"></textarea></label>',
 '<div id="miNoteCalendarDetectedList" class="minote-calendar-detected-list" aria-live="polite" hidden></div>',
 '<button type="button" id="miNoteCalendarExtract">Detectar fecha y horario</button>',
 '<p id="miNoteCalendarDetectionFeedback" class="minote-calendar-detection-feedback" role="status" aria-live="polite">Ingrese una fecha como 15/12 o 05/01 y pulse Detectar.</p>',
 '<div class="minote-calendar-fields">',
 '<label class="field">Título del evento<input id="miNoteCalendarEventTitle" maxlength="160" placeholder="Título o motivo"></label>',
 '<div class="minote-calendar-row"><label class="field">Fecha<input id="miNoteCalendarDate" type="date"></label>',
 '<label class="field">Hora<input id="miNoteCalendarTime" type="time"></label></div>',
 '<div class="minote-calendar-row minote-calendar-endtime-row"><label class="field">Hora término<input id="miNoteCalendarEndTime" type="time"></label>',
 '<div class="field"><span>Duración rápida</span><div class="minote-duration-group" role="group" aria-label="Duración rápida">',
 '<button type="button" class="minote-duration-btn" data-duration="30">30 min</button>',
 '<button type="button" class="minote-duration-btn" data-duration="60">1 h</button>',
 '<button type="button" class="minote-duration-btn" data-duration="120">2 h</button>',
 '</div></div></div>',
 '<label class="minote-calendar-opt"><input id="miNoteCalendarAllDay" type="checkbox"> Evento de todo el día (sin hora)</label>',
 '<div class="minote-calendar-row"><label class="field">Lugar<input id="miNoteCalendarLocation" maxlength="160" placeholder="Ej. Sala 4, Zoom, Meet"></label>',
 '<label class="field">Repetición<select id="miNoteCalendarRecurrence">',
 '<option value="">Sin repetición</option>',
 '<option value="WEEKLY">Cada semana</option>',
 '<option value="MONTHLY">Cada mes</option>',
 '<option value="DAILY">Cada día</option>',
 '</select></label></div>',
 '<label class="field">Descripción<input id="miNoteCalendarDescription" maxlength="1000" placeholder="Opcional"></label>',
 '<div class="minote-calendar-submit-row"><button type="button" id="miNoteCalendarOpen">Revisar en Google Calendar</button>',
 '<button type="button" id="miNoteCalendarExportIcs" class="minote-ics-btn">Exportar .ics</button></div>',
 '</div>',
 '<p id="miNoteCalendarStatus" role="status" class="minote-calendar-status" aria-live="polite"></p>'
].join('');
document.body.append(dialog);
const status=(str)=>{$('miNoteCalendarStatus').textContent=str;};
const auto=$('miNoteCalendarAuto'),textBox=$('miNoteCalendarText'),allDay=$('miNoteCalendarAllDay');
const eventTitle=$('miNoteCalendarEventTitle'),date=$('miNoteCalendarDate'),time=$('miNoteCalendarTime');
const endTimeInput=$('miNoteCalendarEndTime'),locationInput=$('miNoteCalendarLocation');
const recurrenceSelect=$('miNoteCalendarRecurrence'),desc=$('miNoteCalendarDescription');
const durationButtons=[...dialog.querySelectorAll('.minote-duration-btn')];
const RECURRENCE_LABELS={DAILY:'Cada día',WEEKLY:'Cada semana',MONTHLY:'Cada mes'};
const TIME_RE=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
function recurrenceFromFreq(freq){
 const f=String(freq||'').toUpperCase();
 return RECURRENCE_LABELS[f]?{freq:f,label:RECURRENCE_LABELS[f]}:null;
}
function computeEndTimeFromDuration(startTime,minutes){
 if(!TIME_RE.test(startTime||''))return '';
 const [h,m]=startTime.split(':').map(Number);
 const total=Math.min(23*60+59,h*60+m+minutes);
 return String(Math.floor(total/60)).padStart(2,'0')+':'+String(total%60).padStart(2,'0');
}
function buildCalendarProposal(draft){
 const cleanTime=draft.allDay?'':(draft.time||'');
 const rawEnd=draft.allDay?'':(draft.endTime||'');
 const validEnd=TIME_RE.test(cleanTime)&&TIME_RE.test(rawEnd)&&rawEnd>cleanTime?rawEnd:'';
 const cleanLocation=String(draft.location||'').trim().slice(0,160);
 const rec=draft.recurrence?.freq?recurrenceFromFreq(draft.recurrence.freq):null;
 const notes=[];
 const baseDesc=String(draft.description||'').trim();
 if(baseDesc)notes.push(baseDesc);
 if(cleanLocation&&!baseDesc.includes(cleanLocation))notes.push('Lugar: '+cleanLocation);
 if(rec&&!baseDesc.includes(rec.label))notes.push('Repetición: '+rec.label);
 return {title:String(draft.title||'').trim(),date:draft.date||'',time:cleanTime,
  endTime:validEnd,allDay:!!draft.allDay,location:cleanLocation,
  recurrence:rec,description:notes.join('\n').slice(0,3000)};
}
function downloadIcs(content,filename){
 if(!content||typeof URL?.createObjectURL!=='function')return false;
 const blob=new Blob([content],{type:'text/calendar;charset=utf-8'});
 const url=URL.createObjectURL(blob);
 const link=document.createElement('a');
 link.href=url;link.download=filename;
 document.body.append(link);link.click();link.remove();
 setTimeout(()=>URL.revokeObjectURL(url),1500);
 return true;
}
let busy=false,modelAvailable=false,detectTimer=0,lastSignature='',suggestionSignature='',pendingReminder=null;
const importedPageIds=[],importSeen=new Set(),suggestionQueue=[];
let importingScan=false,importScanSerial=0;
const ledger=createReminderLedger(window.localStorage);
const agendaInbox=createAgendaInbox(window.localStorage);
const inkCursor=createIncrementalCursor();
let editingInboxId=null;
let silentScanning=false;
// Predeterminado activo cuando no existe una elección previa; desactivarlo se respeta.
try{auto.checked=localStorage.getItem('minote_calendar_auto_v054')!=='0';}catch{auto.checked=true;}
auto.addEventListener('change',()=>{
 try{localStorage.setItem('minote_calendar_auto_v054',auto.checked?'1':'0');}catch{}
 if(!auto.checked){clearTimeout(detectTimer);closeSuggestion();suggestionQueue.length=0;}
 else void checkModel({silent:true}).then(()=>void scanImportedPages());
 status(auto.checked?'Detección automática activada. Solo se proponen eventos con fechas reconocibles.':
  'Detección automática desactivada.');
});
function toggleTime(){
 const off=allDay.checked;
 time.disabled=off;
 endTimeInput.disabled=off;
 for(const btn of durationButtons)btn.disabled=off;
}
allDay.addEventListener('change',toggleTime);
for(const btn of durationButtons){
 btn.addEventListener('click',()=>{
  if(allDay.checked)return;
  const computed=computeEndTimeFromDuration(time.value,Number(btn.dataset.duration||60));
  if(!computed){status('Indique primero la hora de inicio para calcular la hora de término.');return;}
  endTimeInput.value=computed;
 });
}
toggleTime();
async function checkModel({silent=false}={}){
 try{
  const state=await bridge.modelStatus();
  modelAvailable=!!state.downloaded;
  $('miNoteCalendarDownload').hidden=modelAvailable;
  if(!silent)status(modelAvailable?'Modelo español disponible. El reconocimiento se ejecuta en su teléfono.':
   'Para reconocer escritura, descargue una vez el modelo español (~20 MB). También puede escribir el recordatorio manualmente.');
 }catch(error){
  modelAvailable=false;
  if(!silent)status('Reconocimiento automático no disponible: '+error.message+'. Puede escribir el recordatorio manualmente.');
 }
}
function show(){
 if(shell.open)shell.close();
 if(!dialog.open)dialog.showModal();
 void checkModel();
}
menuButton.addEventListener('click',show);
$('miNoteCalendarClose').addEventListener('click',()=>dialog.close());
dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close();});
dialog.addEventListener('close',()=>{editingInboxId=null;maybeShowNextSuggestion();});
$('miNoteCalendarDownload').addEventListener('click',async()=>{
 if(busy)return;
 if(!confirm('¿Descargar el modelo de escritura en español (~20 MB)? Solo se descarga el modelo; sus notas no se envían.'))return;
 busy=true;$('miNoteCalendarDownload').disabled=true;
 status('Descargando el modelo español para reconocimiento local…');
 try{
  await bridge.downloadModel();modelAvailable=true;
  $('miNoteCalendarDownload').hidden=true;
  void scanImportedPages();
  status('Modelo descargado. Puede reconocer escritura sin conexión.');
 }catch(e){status('No fue posible descargar el modelo: '+e.message);}
 finally{busy=false;$('miNoteCalendarDownload').disabled=false;}
});
function strokesForRecognition({incremental=false}={}){
 const pg=snapshot();
 if(!pg||!Array.isArray(pg.strokes))throw Error('No hay una hoja activa.');
 if(incremental){
  const previous=inkCursor.previous(pg);
  const strokes=incrementalStrokes(pg,previous);
  if(strokes.length)inkCursor.commit(pg);
  return toReadingPaths(strokes,pg.orientation||'landscape-cw');
 }
 const input=pg.strokes.filter(s=>Array.isArray(s.pts)&&s.pts.length>=2).slice(-125)
  .map(s=>s.pts.filter(p=>Number.isFinite(p?.[0])&&Number.isFinite(p?.[1]))
   .filter((_,i)=>i%Math.max(1,Math.ceil(s.pts.length/110))===0)
   .map(p=>[p[0],p[1]])).filter(p=>p.length>=2);
 if(!input.length)throw Error('La hoja no contiene escritura suficiente.');
 const count=input.reduce((sum,p)=>sum+p.length,0);
 if(count>14000)throw Error('La hoja es demasiado extensa. Use un cuaderno con menos notas para el reconocimiento.');
 return toReadingPaths(input,pg.orientation||'landscape-cw');
}
function showDetectedEvents(events){
 const holder=$('miNoteCalendarDetectedList');
 holder.replaceChildren();
 holder.hidden=!events.length;
 if(!events.length)return;
 const intro=document.createElement('p');
 intro.textContent=events.length+' compromiso(s) reconocido(s). Seleccione uno para revisar sus datos:';
 holder.append(intro);
 for(const event of events){
  const button=document.createElement('button');
  button.type='button';button.className='minote-calendar-detected-item';
  button.textContent=(event.needsTitle?'Motivo por completar':event.title)+' · '+event.date+(event.time?' · '+event.time:' · todo el día')+
   (event.needsReview?' · Año inferido: confirmar':'');
  button.addEventListener('click',()=>{
   textBox.value=event.source||event.title+' '+event.date+' '+event.time;
   eventTitle.value=event.needsTitle?'':event.title;
   date.value=event.date;
   time.value=event.time||'';
   endTimeInput.value=event.endTime||'';
   locationInput.value=event.location||'';
   recurrenceSelect.value=event.recurrence?.freq||'';
   allDay.checked=event.allDay;toggleTime();
   desc.value='';
   const feedback=$('miNoteCalendarDetectionFeedback');
   feedback.textContent='Seleccionado: '+button.textContent+(event.needsTitle?'. Escriba el motivo antes de abrir Calendar.':'. Revise antes de abrir Google Calendar.');
   feedback.dataset.state='success';
  });
  holder.append(button);
 }
}
async function recognize({silent=false}={}){
 if(busy)return;
 if(!modelAvailable){
  if(!silent){show();status('Primero descargue el modelo español para reconocer su escritura.');}
  return;
 }
 busy=true;
 if(!silent)status('Interpretando las notas escritas en esta hoja…');
 try{
  // La nota puede ser "Reunión" / "11/12" / "14:00" en tres renglones.
  // Procesar bloques físicos completos antes de intentar el OCR global anterior.
  const active=snapshot();
  if(active?.strokes?.length){
   const extracted=await recognizeImportedPage(active,args=>bridge.recognize(args));
   if(!silent)showDetectedEvents(extracted);
   for(const proposal of extracted)enqueueImportedSuggestion(proposal,{imported:false,pageId:active.id});
   if(extracted.length){
    if(!silent){
     textBox.value=extracted[0].source||'';
     eventTitle.value=extracted[0].needsTitle?'':extracted[0].title;
     date.value=extracted[0].date;
     time.value=extracted[0].time||'';
     endTimeInput.value=extracted[0].endTime||'';
     locationInput.value=extracted[0].location||'';
     recurrenceSelect.value=extracted[0].recurrence?.freq||'';
     allDay.checked=!!extracted[0].allDay;toggleTime();
     const feedback=$('miNoteCalendarDetectionFeedback');
     feedback.textContent='Reconocido: '+extracted[0].title+' · '+extracted[0].date+' · '+(extracted[0].time||'todo el día')+'.'+
      (extracted[0].needsReview?' Año inferido por la fecha del teléfono; revíselo antes de guardar.':'');
     feedback.dataset.state='success';
     status(extracted.length+' compromiso(s) detectado(s) en esta hoja y añadidos a la bandeja de revisión.');
    }else maybeShowNextSuggestion();
    return;
   }
   if(silent)return; // No inventar eventos de OCR global de una nota incompleta.
  }
  const strokes=strokesForRecognition({incremental:silent});
  if(!strokes.length)return;
  const result=await bridge.recognize({strokes});
  const candidates=(result.candidates||[]).map(String);
  const mathMode=!!window.MiNoteMath?.enabled;
  const automatic=silent?candidates.map(x=>({text:x,event:autoReminderCandidate(x,{mathMode})}))
   .find(item=>item.event):null;
  const selected=silent?(result.text||automatic?.text||''):(candidates.find(x=>parseReminder(x))||result.text||'');
  if(!selected.trim()){
   if(!silent)status('No se pudo reconocer texto en la hoja. Puede escribir el recordatorio manualmente.');
   return;
  }
  if(!silent){textBox.value=selected;applyText();status('Texto reconocido. Revise el título, fecha y hora antes de continuar.');}
  else{
   const event=automatic?.event;
   // Usar primero la lectura por renglones; nunca crear una propuesta mezclando títulos.
   const contextual=extractImportedReminders(result.text||selected,{now:new Date()});
   if(contextual.length){
    for(const proposal of contextual)enqueueImportedSuggestion(proposal,{imported:false,pageId:snapshot()?.id||''});
    maybeShowNextSuggestion();
    return;
   }
   if(!event||ledger.has(event)||pendingReminder){maybeShowNextSuggestion();return;}
   const signature=reminderKey(event);
   if(signature===suggestionSignature)return;
   suggestionSignature=signature;
   enqueueImportedSuggestion(event,{imported:false,pageId:snapshot()?.id||''});
   maybeShowNextSuggestion();
  }
 }catch(error){
  if(!silent)status('No fue posible interpretar la escritura: '+error.message+'. Puede escribir el recordatorio manualmente.');
 }finally{busy=false;}
}
$('miNoteCalendarScan').addEventListener('click',()=>void recognize());
function applyText(){
 const feedback=$('miNoteCalendarDetectionFeedback');
 const parsed=parseReminder(textBox.value);
 if(!parsed){
  feedback.textContent='No se reconoció una fecha válida. Pruebe 15/12, 05/01 o 25/11/2026.';
  feedback.dataset.state='error';
  status(feedback.textContent);
  return;
 }
 eventTitle.value=parsed.title;
 date.value=parsed.date;
 time.value=parsed.time||'';
 endTimeInput.value=parsed.endTime||'';
 locationInput.value=parsed.location||'';
 recurrenceSelect.value=parsed.recurrence?.freq||'';
 allDay.checked=parsed.allDay;toggleTime();
 desc.value='';
 const explanation=parsed.yearExplicit?'':' Año calculado según la fecha actual del teléfono; revíselo.';
 const message='Detectado: '+parsed.title+' · '+parsed.date+(parsed.time?' · '+parsed.time:' · todo el día')+'.'+explanation;
 feedback.textContent=message;
 feedback.dataset.state='success';
 status(message);
}
$('miNoteCalendarExtract').addEventListener('click',applyText);
$('miNoteCalendarOpen').addEventListener('click',async()=>{
 const proposal=buildCalendarProposal({title:eventTitle.value.trim(),date:date.value,time:time.value,
  endTime:endTimeInput.value,allDay:allDay.checked,location:locationInput.value.trim(),
  recurrence:recurrenceFromFreq(recurrenceSelect.value),description:desc.value.trim()});
 if(!calendarDraftIsValid(proposal)){status('Revise el título, la fecha y la hora. No se abrió Calendar.');return;}
 if(!allDay.checked&&endTimeInput.value&&!proposal.endTime){
  status('La hora de término debe ser posterior a la hora de inicio.');return;
 }
 if(!confirm('¿Abrir la propuesta «'+proposal.title+'» del '+proposal.date+
   ' en su calendario? Tendrá que confirmar el guardado en Calendar.'))return;
 try{
  await bridge.openCalendar(proposal);
  // Se recuerda que ya se ofreció el evento; no se afirma que Calendar lo guardó.
  ledger.mark(proposal,'opened');
  if(editingInboxId){agendaInbox.setStatus(editingInboxId,'opened');editingInboxId=null;renderInbox();}
  closeSuggestion();
  status('Se abrió el formulario de Calendar. Revise la cuenta, los avisos y pulse Guardar allí.');
 }catch(err){status('No se pudo abrir Calendar: '+err.message+'. Instale o habilite una aplicación de calendario.');}
});
$('miNoteCalendarExportIcs').addEventListener('click',()=>{
 const proposal=buildCalendarProposal({title:eventTitle.value.trim(),date:date.value,time:time.value,
  endTime:endTimeInput.value,allDay:allDay.checked,location:locationInput.value.trim(),
  recurrence:recurrenceFromFreq(recurrenceSelect.value),description:desc.value.trim()});
 if(!calendarDraftIsValid(proposal)){status('Revise el título, la fecha y la hora antes de exportar .ics.');return;}
 const ics=buildIcsCalendar([proposal],{calName:'Mi Note X10'});
 if(downloadIcs(ics,'minote-'+proposal.date+'.ics')){
  status('Archivo .ics exportado. Puede abrirlo en cualquier calendario.');
 }else{
  status('No fue posible iniciar la descarga del archivo .ics en este entorno.');
 }
});
function closeSuggestion(){
 const prompt=$('miNoteCalendarSuggestion');
 if(prompt)prompt.hidden=true;
 pendingReminder=null;
 suggestionSignature='';
 queueMicrotask(()=>maybeShowNextSuggestion());
}
function formatProposal(event){
 const timePart=event.time?(event.endTime?event.time+'–'+event.endTime:event.time):'Todo el día';
 return event.date.split('-').reverse().join('/')+' · '+timePart+
  (event.location?' · '+event.location:'')+
  (event.recurrence?.freq?' · '+(event.recurrence.label||RECURRENCE_LABELS[event.recurrence.freq]||event.recurrence.freq):'');
}
function announce(event){
 if(dialog.open||ledger.has(event)||!auto.checked)return;
 pendingReminder=event;
 let prompt=$('miNoteCalendarSuggestion');
 if(!prompt){
  prompt=document.createElement('section');
  prompt.id='miNoteCalendarSuggestion';
  prompt.setAttribute('role','alertdialog');
  prompt.setAttribute('aria-label','Posible recordatorio detectado');
  prompt.innerHTML=[
   '<div class="minote-suggestion-title">¿Agregar este recordatorio a Calendar?</div>',
   '<div class="minote-suggestion-event" id="miNoteCalendarSuggestionEvent"></div>',
   '<div class="minote-suggestion-actions">',
   '<button id="miNoteCalendarSuggestionAdd" type="button">Agregar</button>',
   '<button id="miNoteCalendarSuggestionEdit" type="button">Editar</button>',
   '<button id="miNoteCalendarSuggestionDismiss" type="button">Descartar</button>',
   '</div>'
  ].join('');
  document.body.append(prompt);
  $('miNoteCalendarSuggestionAdd').addEventListener('click',async()=>{
   const selected=pendingReminder;
   if(!selected)return;
   $('miNoteCalendarSuggestionAdd').disabled=true;
   try{
    // No guarda automáticamente: Android Calendar presenta el formulario.
    await bridge.openCalendar(buildCalendarProposal({...selected,description:''}));
    ledger.mark(selected,'opened');
    closeSuggestion();
   }catch(error){
    status('No se pudo abrir Calendar: '+error.message);
    $('miNoteCalendarSuggestionAdd').disabled=false;
   }
  });
  $('miNoteCalendarSuggestionEdit').addEventListener('click',()=>{
   if(!pendingReminder)return;
   textBox.value=pendingReminder.source||pendingReminder.title+' '+formatProposal(pendingReminder);
   applyText();
   closeSuggestion();
   show();
  });
  $('miNoteCalendarSuggestionDismiss').addEventListener('click',()=>{
   if(pendingReminder)ledger.mark(pendingReminder,'dismissed');
   closeSuggestion();
  });
 }
 $('miNoteCalendarSuggestionEvent').textContent=event.title+' · '+formatProposal(event)+
  (event.fromImportedPage?' · Hoja Huion importada':'');
 $('miNoteCalendarSuggestionAdd').disabled=false;
 prompt.hidden=false;
}

/* V0.58: cada hoja física se guarda antes de revisar OCR. El análisis se
 * ejecuta DESPUÉS de importar; nunca bloquea BLE ni elimina trazos. */
const importDialog=$('x10MemoryDialog');
const archiveDialog=$('x10ArchiveDialog');
const importInfo=document.createElement('p');
importInfo.id='miNoteImportedCalendarSummary';
importInfo.className='minote-calendar-import-summary';
importInfo.setAttribute('role','status');
importInfo.setAttribute('aria-live','polite');
importInfo.textContent='Al recuperar hojas nuevas, Mi Note buscará reuniones y recordatorios.';
const memoryStatus=$('x10MemoryProgress');
if(memoryStatus)memoryStatus.after(importInfo);
function importedSummary(text){importInfo.textContent=text;}
function enqueueImportedSuggestion(event,{imported=true,pageId=''}={}){
 const proposal={...event,pageId:pageId||event.pageId||'',fromImportedPage:imported};
 if(!reminderKey(proposal)||ledger.has(proposal))return;
 const result=agendaInbox.add(proposal);
 if(result.added||result.updated)updateInboxCount();
}
function maybeShowNextSuggestion(){
 // Modo silencioso: no superponer avisos mientras la persona escribe.
 // Los compromisos permanecen en una bandeja local hasta su confirmación.
 while(suggestionQueue.length){
  const item=suggestionQueue.shift();
  enqueueImportedSuggestion(item,{imported:item.fromImportedPage!==false,pageId:item.pageId});
 }
 updateInboxCount();
}
const inboxDialog=document.createElement('dialog');
inboxDialog.id='miNoteCalendarInboxDialog';
inboxDialog.className='dialog minote-calendar-inbox';
inboxDialog.innerHTML='<div class="dialog-head"><h2>Compromisos por revisar</h2>'+
 '<div class="minote-inbox-head-actions">'+
 '<button type="button" id="miNoteInboxExportAll" class="minote-ics-btn" hidden>Exportar .ics</button>'+
 '<button type="button" class="icon-btn" id="miNoteInboxClose" aria-label="Cerrar">✕</button></div></div>'+
 '<p class="minote-calendar-hint">Sugerencias guardadas solo en este dispositivo. Nada se añade a Google Calendar sin su confirmación.</p>'+
 '<div id="miNoteInboxList"></div>';
document.body.append(inboxDialog);
$('miNoteInboxClose').addEventListener('click',()=>inboxDialog.close());
$('miNoteInboxExportAll').addEventListener('click',()=>{
 const items=agendaInbox.all();
 if(!items.length)return;
 const ordered=sortAgendaChronologically(items).ordered;
 const ics=buildIcsCalendar(ordered,{calName:'Mi Note X10 Agenda'});
 const stamp=new Date().toISOString().slice(0,10);
 if(!downloadIcs(ics,'minote-agenda-'+stamp+'.ics')){
  alert('No fue posible iniciar la descarga del archivo .ics en este entorno.');
 }
});
inboxDialog.addEventListener('click',e=>{if(e.target===inboxDialog)inboxDialog.close();});
inboxButton.addEventListener('click',()=>{if(shell.open)shell.close();renderInbox();inboxDialog.showModal();});
function updateInboxCount(){
 const n=agendaInbox.count();
 inboxButton.textContent='▤ Compromisos por revisar ('+n+')';
}
function renderInbox({focusNext=false}={}){
 updateInboxCount();
 const holder=$('miNoteInboxList');holder.replaceChildren();
 const exportAllBtn=$('miNoteInboxExportAll');
 const items=agendaInbox.all();
 if(exportAllBtn)exportAllBtn.hidden=!items.length;
 if(!items.length){const empty=document.createElement('p');empty.textContent='Sin compromisos pendientes.';holder.append(empty);return;}
 const grouped=sortAgendaChronologically(items);
 const conflicts=detectScheduleConflicts(items);
 const sections=[
  {key:'today',label:'Hoy',list:grouped.today},
  {key:'week',label:'Esta semana',list:grouped.week},
  {key:'upcoming',label:'Próximos',list:grouped.upcoming},
  {key:'past',label:'Anteriores',list:grouped.past}
 ];
 let firstCard=null;
 for(const section of sections){
  if(!section.list.length)continue;
  const heading=document.createElement('div');heading.className='minote-inbox-section-head';
  const badge=document.createElement('span');badge.className='minote-inbox-section-badge';
  badge.dataset.bucket=section.key;badge.textContent=section.label;
  const count=document.createElement('span');count.className='minote-inbox-section-count';
  count.textContent=section.list.length+' compromiso'+(section.list.length===1?'':'s');
  heading.append(badge,count);holder.append(heading);
  for(const item of section.list){
   const e=item.event;
   const card=document.createElement('section');card.className='minote-inbox-item';
   card.tabIndex=-1;
   if(!firstCard)firstCard=card;
   const headerRow=document.createElement('div');headerRow.className='minote-inbox-item-head';
   const title=document.createElement('strong');title.textContent=e.title;headerRow.append(title);
   if(conflicts.has(item.id)){
    const pill=document.createElement('span');pill.className='minote-inbox-conflict-pill';
    pill.setAttribute('role','status');pill.textContent='Choque de horario';
    headerRow.append(pill);
   }
   card.append(headerRow);
   const detail=document.createElement('p');
   detail.textContent=formatProposal(e)+(e.fromImportedPage?' · Hoja importada':'')+(e.needsTitle?' · Motivo pendiente de identificar':'');
   card.append(detail);
   if(e.possibleCorrection){
    const warning=document.createElement('p');warning.className='minote-inbox-warning';
    warning.textContent='Posible cambio de horario: '+(e.previousTime||'todo el día')+' → '+(e.time||'todo el día')+
     (e.previousStatus==='opened'?'. Si ya guardó el evento en Calendar, edite el original allí; Mi Note no puede modificarlo automáticamente.':'. Revise antes de agregar.');
    card.append(warning);
   }
   const actions=document.createElement('div');actions.className='minote-inbox-actions';
   const makeButton=(label,callback,cls='')=>{
    const btn=document.createElement('button');btn.type='button';btn.textContent=label;
    if(cls)btn.className=cls;
    btn.addEventListener('click',callback);actions.append(btn);return btn;
   };
   const openAndMark=async(advance=false)=>{
    try{
     await bridge.openCalendar(buildCalendarProposal({...e,description:''}));
     agendaInbox.setStatus(item.id,'opened');ledger.mark(e,'opened');
     renderInbox({focusNext:advance});
    }catch(error){alert('No se pudo abrir Calendar: '+error.message);}
   };
   if(e.needsTitle){
    makeButton('Completar motivo',()=>{
     editingInboxId=item.id;inboxDialog.close();show();
     eventTitle.value='';date.value=e.date;time.value=e.time||'';
     endTimeInput.value=e.endTime||'';locationInput.value=e.location||'';
     recurrenceSelect.value=e.recurrence?.freq||'';
     allDay.checked=!!e.allDay;toggleTime();textBox.value=e.source||'';desc.value='';
     status('Se detectaron fecha y hora. Escriba el motivo del recordatorio y revise los datos.');
    });
   }else if(e.possibleCorrection&&e.previousStatus==='opened'){
    makeButton('Revisar cambio',()=>alert('Para evitar duplicados, abra Google Calendar y edite manualmente el evento original. Mi Note no tiene permiso para editar su calendario.'));
   }else{
    makeButton('Agregar',()=>void openAndMark(false));
    if(items.length>1){
     makeButton('Agendar y siguiente →',()=>void openAndMark(true),'minote-inbox-next-btn');
    }
   }
   makeButton(e.possibleCorrection&&e.previousStatus==='opened'?'Cómo actualizar':'Editar',()=>{
    if(e.possibleCorrection&&e.previousStatus==='opened'){
     alert('Mi Note no puede editar eventos existentes en Google Calendar. Abra el evento original en su calendario y cambie la hora manualmente. Cuando termine, pulse «Ya lo revisé» en esta bandeja.');
     return;
    }
    editingInboxId=item.id;
    inboxDialog.close();
    show();
    eventTitle.value=e.needsTitle?'':e.title;date.value=e.date;time.value=e.time||'';
    endTimeInput.value=e.endTime||'';locationInput.value=e.location||'';
    recurrenceSelect.value=e.recurrence?.freq||'';
    allDay.checked=!!e.allDay;toggleTime();
    textBox.value=e.source||'';desc.value='';
    status('Revise la propuesta. Google Calendar debe confirmar el guardado.');
   });
   makeButton(e.possibleCorrection&&e.previousStatus==='opened'?'Ya lo revisé':'Descartar',()=>{
    agendaInbox.setStatus(item.id,'dismissed');ledger.mark(e,'dismissed');renderInbox();
   });
   card.append(actions);holder.append(card);
  }
 }
 if(focusNext&&firstCard){
  firstCard.classList.add('minote-inbox-item-next');
  firstCard.scrollIntoView?.({behavior:'smooth',block:'nearest'});
  firstCard.focus?.();
 }
}
updateInboxCount();
async function scanImportedPages(){
 if(importingScan||!auto.checked||!importedPageIds.length)return;
 if(!modelAvailable){
  await checkModel({silent:true});
  if(!modelAvailable){
   importedSummary('Hojas guardadas. Para reconocer fechas automáticamente, descargue una vez el modelo español en Recordatorios y Calendar.');
   return;
  }
 }
 importingScan=true;
 const serial=++importScanSerial;
 let scanned=0,found=0,partial=0;
 importedSummary('Revisando reuniones en las hojas importadas, sin modificar los originales…');
 try{
  while(importedPageIds.length&&auto.checked&&serial===importScanSerial){
   const item=importedPageIds.shift();
   const pg=window.MiNoteCalendarImportRead?.(item.notebookId,item.pageId);
   if(!pg)continue;
   if(pg.huion?.partial){partial++;continue;}
   const events=await recognizeImportedPage(pg,args=>bridge.recognize(args));
   scanned++;
   for(const event of events){
    if(ledger.has(event))continue;
    const before=agendaInbox.count();
    enqueueImportedSuggestion({...event,pageId:pg.id},{pageId:pg.id});
    if(agendaInbox.count()>before)found++;
   }
  }
 }catch(error){
  importedSummary('Revisión interrumpida: '+(error?.message||String(error))+'. Las páginas importadas se conservaron.');
 }finally{
  importingScan=false;
  if(auto.checked){
   importedSummary('Revisión local terminada: '+scanned+' hojas revisadas; '+found+
    ' compromisos nuevos por confirmar'+(partial?'; '+partial+' hojas parciales omitidas':'')+
    '. Cierre esta ventana para ver los avisos.');
   maybeShowNextSuggestion();
  }
 }
}
document.addEventListener('minote:x10-page-imported',({detail})=>{
 if(!detail?.notebookId||!detail?.pageId||!auto.checked)return;
 const id=String(detail.notebookId)+'|'+String(detail.pageId);
 if(importSeen.has(id))return;
 importSeen.add(id);
 importedPageIds.push({notebookId:detail.notebookId,pageId:detail.pageId});
});
document.addEventListener('minote:x10-import-finished',()=>void scanImportedPages());
importDialog?.addEventListener('close',()=>{
 if(importedPageIds.length)void scanImportedPages();
 maybeShowNextSuggestion();
});
archiveDialog?.addEventListener('close',()=>maybeShowNextSuggestion());

document.addEventListener('minote:stroke-finished',()=>{
 if(!auto.checked||!modelAvailable||document.hidden||dialog.open||window.MiNoteMath?.enabled)return;
 clearTimeout(detectTimer);
 detectTimer=setTimeout(()=>{
  const pg=snapshot();if(!pg)return;
  const signature=pg.id+'|'+pg.strokes?.length;
  if(signature===lastSignature)return;
  lastSignature=signature;
  void recognize({silent:true});
 },6500);
});
document.addEventListener('visibilitychange',()=>{
 if(document.hidden){clearTimeout(detectTimer);closeSuggestion();}
 else if(auto.checked)void checkModel({silent:true});
});
// Recuperar el estado real de ML Kit al iniciar la app; la casilla se
// conserva entre sesiones, pero modelAvailable comienza en false.
if(auto.checked)void checkModel({silent:true});
