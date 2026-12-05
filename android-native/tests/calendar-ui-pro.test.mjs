import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildIcsEvent,buildIcsCalendar,escapeIcsText} from '../src/calendar/ics-export.mjs';
import {createAgendaInbox,sortAgendaChronologically,detectScheduleConflicts} from '../src/calendar/agenda-inbox.mjs';

const read=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const makeStore=()=>{const data=new Map();return {
 getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,v)
};};

test('escapeIcsText escapa caracteres especiales RFC 5545',()=>{
 assert.equal(escapeIcsText('Sala 4, Piso 2; Edificio\\A\nTraer acta'),
  'Sala 4\\, Piso 2\\; Edificio\\\\A\\nTraer acta');
});

test('buildIcsEvent genera VEVENT completo con endTime, location, description y RRULE',()=>{
 const now=new Date('2026-11-20T15:00:00Z');
 const vevent=buildIcsEvent({
  id:'evt-1',
  title:'Reunión PIE, Sala 4; coordinación',
  date:'2026-11-25',
  time:'15:30',
  endTime:'17:00',
  allDay:false,
  location:'Sala 4, Piso 2',
  description:'Revisar casos\nTraer informe',
  recurrence:{freq:'WEEKLY',label:'Cada semana'}
 },now);
 assert.ok(vevent.includes('\r\n'));
 assert.doesNotMatch(vevent,/(?<!\r)\n/);
 assert.match(vevent,/^BEGIN:VEVENT\r\n/);
 assert.match(vevent,/\r\nEND:VEVENT$/);
 assert.match(vevent,/UID:minote-20261125-[0-9a-f]{8}@minotex10\.local/);
 assert.match(vevent,/DTSTAMP:20261120T150000Z/);
 assert.match(vevent,/DTSTART:20261125T153000/);
 assert.match(vevent,/DTEND:20261125T170000/);
 assert.match(vevent,/SUMMARY:Reunión PIE\\, Sala 4\\; coordinación/);
 assert.match(vevent,/LOCATION:Sala 4\\, Piso 2/);
 assert.match(vevent,/DESCRIPTION:Revisar casos\\nTraer informe/);
 assert.match(vevent,/RRULE:FREQ=WEEKLY/);
});

test('buildIcsEvent usa 60 min por defecto y cruza medianoche correctamente',()=>{
 const vevent=buildIcsEvent({title:'Guardia nocturna',date:'2026-11-30',time:'23:30',allDay:false},new Date('2026-11-20T10:00:00Z'));
 assert.match(vevent,/DTSTART:20261130T233000/);
 assert.match(vevent,/DTEND:20261201T003000/);
});

test('buildIcsEvent genera VALUE=DATE para eventos de todo el día y omite inválidos',()=>{
 const vevent=buildIcsEvent({title:'Jornada docente',date:'2026-11-30',allDay:true},new Date('2026-11-20T10:00:00Z'));
 assert.match(vevent,/DTSTART;VALUE=DATE:20261130/);
 assert.match(vevent,/DTEND;VALUE=DATE:20261201/);
 assert.doesNotMatch(vevent,/RRULE:/);
 assert.equal(buildIcsEvent({title:'',date:'2026-11-30',allDay:true}),'');
 assert.equal(buildIcsEvent({title:'Mala fecha',date:'2026-02-31',allDay:true}),'');
});

test('buildIcsCalendar envuelve registros de bandeja en VCALENDAR RFC 5545 válido',()=>{
 const now=new Date('2026-11-20T12:00:00Z');
 const ics=buildIcsCalendar([
  {id:'a',event:{title:'Consejo Escolar',date:'2026-11-25',time:'14:00',endTime:'15:00',allDay:false,location:'Zoom'}},
  {id:'bad',event:{title:'',date:'2026-11-25',allDay:true}},
  {id:'b',event:{title:'Entrega actas',date:'2026-11-26',allDay:true,recurrence:{freq:'MONTHLY',label:'Cada mes'}}}
 ],{calName:'Agenda Mi Note',now});
 assert.match(ics,/^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\nPRODID:-\/\/Mi Note X10\/\/Agenda Pro\/\/ES\r\n/);
 assert.match(ics,/X-WR-CALNAME:Agenda Mi Note\r\n/);
 assert.match(ics,/END:VCALENDAR\r\n$/);
 assert.equal((ics.match(/BEGIN:VEVENT/g)||[]).length,2);
 assert.equal((ics.match(/END:VEVENT/g)||[]).length,2);
 assert.doesNotMatch(ics,/(?<!\r)\n/);
});

test('agenda-inbox conserva endTime, location y recurrence y es retrocompatible',()=>{
 const store=makeStore();
 // Registro legado sin campos Pro
 store.setItem('minote_calendar_inbox_v060',JSON.stringify([
  {id:'legacy-1',status:'pending',event:{title:'Taller legado',date:'2026-11-24',time:'10:00',allDay:false},createdAt:1}
 ]));
 const inbox=createAgendaInbox(store);
 const legacy=inbox.all()[0];
 assert.equal(legacy.event.title,'Taller legado');
 assert.equal(legacy.event.endTime,'');
 assert.equal(legacy.event.location,'');
 assert.equal(legacy.event.recurrence,null);

 const added=inbox.add({
  title:'Consejo Técnico',date:'2026-11-25',time:'15:00',endTime:'16:30',
  allDay:false,location:'Sala 4',recurrence:{freq:'WEEKLY',label:'Cada semana'}
 });
 assert.equal(added.added,true);
 const reloaded=createAgendaInbox(store).all().find(x=>x.event.title==='Consejo Técnico');
 assert.equal(reloaded.event.endTime,'16:30');
 assert.equal(reloaded.event.location,'Sala 4');
 assert.deepEqual(reloaded.event.recurrence,{freq:'WEEKLY',label:'Cada semana'});
});

test('sortAgendaChronologically clasifica Hoy, Esta semana, Próximos y Anteriores en orden',()=>{
 const now=new Date(2026,10,20,10,0); // 2026-11-20
 const items=[
  {id:'u1',event:{title:'Acto fin de año',date:'2026-12-10',time:'10:00',allDay:false}},
  {id:'t2',event:{title:'Reunión tarde',date:'2026-11-20',time:'16:00',allDay:false}},
  {id:'p1',event:{title:'Cita pasada',date:'2026-11-18',time:'09:00',allDay:false}},
  {id:'t0',event:{title:'Feriado escolar',date:'2026-11-20',time:'',allDay:true}},
  {id:'w1',event:{title:'Taller semanal',date:'2026-11-27',time:'11:00',allDay:false}},
  {id:'t1',event:{title:'Reunión mañana',date:'2026-11-20',time:'09:30',allDay:false}}
 ];
 const sorted=sortAgendaChronologically(items,now);
 assert.deepEqual(sorted.past.map(x=>x.id),['p1']);
 assert.deepEqual(sorted.today.map(x=>x.id),['t0','t1','t2']);
 assert.deepEqual(sorted.week.map(x=>x.id),['w1']);
 assert.deepEqual(sorted.upcoming.map(x=>x.id),['u1']);
 assert.deepEqual(sorted.ordered.map(x=>x.id),['p1','t0','t1','t2','w1','u1']);
});

test('detectScheduleConflicts detecta superposiciones reales e ignora contiguos y todo el día',()=>{
 const items=[
  {id:'a',event:{title:'Reunión A',date:'2026-11-25',time:'14:00',endTime:'15:30',allDay:false}},
  {id:'b',event:{title:'Reunión B',date:'2026-11-25',time:'15:00',allDay:false}}, // choca con A (15:00 < 15:30)
  {id:'c',event:{title:'Reunión C',date:'2026-11-25',time:'16:00',endTime:'17:00',allDay:false}}, // contiguo a B (15:00-16:00) -> sin choque
  {id:'d',event:{title:'Jornada',date:'2026-11-25',time:'',allDay:true}}, // todo el día -> sin choque
  {id:'e',event:{title:'Otro día',date:'2026-11-26',time:'14:30',allDay:false}} // otra fecha -> sin choque
 ];
 const conflicts=detectScheduleConflicts(items);
 assert.equal(conflicts.has('a'),true);
 assert.equal(conflicts.has('b'),true);
 assert.deepEqual(conflicts.get('a'),['b']);
 assert.deepEqual(conflicts.get('b'),['a']);
 assert.equal(conflicts.has('c'),false);
 assert.equal(conflicts.has('d'),false);
 assert.equal(conflicts.has('e'),false);
});

test('calendar-ui.js y calendar-ui.css incluyen controles Pro y conservan privacidad',()=>{
 const ui=read('../src/calendar/calendar-ui.js');
 const css=read('../src/calendar/calendar-ui.css');
 // Nuevos controles de formulario
 assert.match(ui,/id="miNoteCalendarEndTime" type="time"/);
 assert.match(ui,/data-duration="30">30 min</);
 assert.match(ui,/data-duration="60">1 h</);
 assert.match(ui,/data-duration="120">2 h</);
 assert.match(ui,/id="miNoteCalendarLocation"[^>]*placeholder="Ej\. Sala 4, Zoom, Meet"/);
 assert.match(ui,/id="miNoteCalendarRecurrence"/);
 assert.match(ui,/value="WEEKLY"/);
 assert.match(ui,/value="MONTHLY"/);
 assert.match(ui,/value="DAILY"/);
 assert.match(ui,/id="miNoteCalendarExportIcs"/);
 // Bandeja mejorada
 assert.match(ui,/sortAgendaChronologically/);
 assert.match(ui,/detectScheduleConflicts/);
 assert.match(ui,/buildIcsCalendar/);
 assert.match(ui,/Choque de horario/);
 assert.match(ui,/Agendar y siguiente →/);
 assert.match(ui,/id="miNoteInboxExportAll"/);
 assert.match(ui,/label:'Hoy'/);
 assert.match(ui,/label:'Esta semana'/);
 assert.match(ui,/label:'Próximos'/);
 // Deshabilita duración y término en todo el día
 assert.match(ui,/endTimeInput\.disabled=off/);
 // CSS de los nuevos elementos
 assert.match(css,/\.minote-duration-btn/);
 assert.match(css,/\.minote-inbox-conflict-pill/);
 assert.match(css,/\.minote-inbox-section-badge/);
 assert.match(css,/\.minote-ics-btn/);
});
