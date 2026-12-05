import test from 'node:test';
import assert from 'node:assert/strict';
import {parseReminder,calendarDraftIsValid} from '../src/calendar/reminder-parser.mjs';
import {autoReminderCandidate} from '../src/calendar/reminder-auto.mjs';
import {extractNaturalMeetings} from '../src/calendar/natural-meetings.mjs';
import {extractContextualAgenda} from '../src/calendar/agenda-context.mjs';

const now=new Date(2026,10,19,12,0); // 19 Nov 2026

test('nombre + fecha + hora de inicio sin palabra clave (1 línea, 3+ letras)',()=>{
 const juan=autoReminderCandidate('Juan 15/12 18:00',{now});
 assert.ok(juan);
 assert.equal(juan.title,'Juan');
 assert.equal(juan.date,'2026-12-15');
 assert.equal(juan.time,'18:00');
 assert.equal(juan.allDay,false);

 const ana=autoReminderCandidate('Ana 20 dic 10:30',{now});
 assert.ok(ana);
 assert.equal(ana.title,'Ana');
 assert.equal(ana.date,'2026-12-20');
 assert.equal(ana.time,'10:30');

 const mec=autoReminderCandidate('Mecánico 12/06 11:00',{now});
 assert.ok(mec);
 assert.equal(mec.title,'Mecánico');
 assert.equal(mec.date,'2027-06-12');
 assert.equal(mec.time,'11:00');

 // Nombres con menos de 3 letras o todo el día sin señal siguen bloqueados
 assert.equal(autoReminderCandidate('Al 15/12 18:00',{now}),null);
 assert.equal(autoReminderCandidate('Juan 15/12',{now}),null);
 assert.equal(autoReminderCandidate('Ana 20 dic',{now}),null);
});

test('nombre + fecha + hora en múltiples líneas sin palabra clave',()=>{
 const threeLines=extractNaturalMeetings('Juan\n15/12\n18:00',{now});
 assert.equal(threeLines.length,1,JSON.stringify(threeLines));
 assert.equal(threeLines[0].title,'Juan');
 assert.equal(threeLines[0].date,'2026-12-15');
 assert.equal(threeLines[0].time,'18:00');
 assert.equal(!!threeLines[0].needsTitle,false);

 const mec=extractNaturalMeetings('Mecánico\n12/06\n11:00',{now});
 assert.equal(mec.length,1,JSON.stringify(mec));
 assert.equal(mec[0].title,'Mecánico');
 assert.equal(mec[0].date,'2027-06-12');
 assert.equal(mec[0].time,'11:00');

 const twoLines=extractNaturalMeetings('Juan\n15/12 18:00',{now});
 assert.equal(twoLines.length,1,JSON.stringify(twoLines));
 assert.equal(twoLines[0].title,'Juan');
 assert.equal(twoLines[0].date,'2026-12-15');
 assert.equal(twoLines[0].time,'18:00');

 const splitTitleDate=extractNaturalMeetings('Ana 20 dic.\n10:30',{now});
 assert.equal(splitTitleDate.length,1,JSON.stringify(splitTitleDate));
 assert.equal(splitTitleDate[0].title,'Ana');
 assert.equal(splitTitleDate[0].date,'2026-12-20');
 assert.equal(splitTitleDate[0].time,'10:30');
});

test('meses abreviados en español con y sin punto',()=>{
 const cases=[
  ['Juan 10 ene 09:00','2027-01-10'],
  ['Juan 10 ene. 09:00','2027-01-10'],
  ['Juan 14 feb 10:00','2027-02-14'],
  ['Juan 05 mar. 11:00','2027-03-05'],
  ['Juan 20 abr 12:00','2027-04-20'],
  ['Juan 15 may 13:00','2027-05-15'],
  ['Juan 12 jun. 14:00','2027-06-12'],
  ['Juan 08 jul 15:00','2027-07-08'],
  ['Juan 19 ago. 16:00','2027-08-19'],
  ['Juan 18 sep 17:00','2027-09-18'],
  ['Juan 18 sept. 17:00','2027-09-18'],
  ['Juan 25 oct 18:00','2027-10-25'],
  ['Juan 25 nov. 19:00','2026-11-25'],
  ['Juan 20 dic 20:00','2026-12-20'],
  ['Juan 20 dic. 2026 20:00','2026-12-20']
 ];
 for(const [input,expected] of cases){
  const r=parseReminder(input,now);
  assert.ok(r,input);
  assert.equal(r.date,expected,input);
  assert.equal(r.title,'Juan',input);
  assert.ok(calendarDraftIsValid(r),input);
 }
 // No confunde "mar" dentro de "María"
 assert.equal(parseReminder('20 María 10:00',now),null);
});

test('agenda contextual soporta encabezados con meses abreviados',()=>{
 const page=['NOV. 2026','Martes 24','09:30 Reunión equipo PIE','DIC 2026','Viernes 11','Juan 18:00'].join('\n');
 const events=extractContextualAgenda(page,{now});
 assert.equal(events.length,2,JSON.stringify(events));
 assert.deepEqual(events.map(e=>[e.title,e.date,e.time]),[
  ['Reunión equipo PIE','2026-11-24','09:30'],
  ['Juan','2026-12-11','18:00']
 ]);
});

test('horarios AM/PM y expresiones coloquiales en español',()=>{
 const cases=[
  ['Juan 15/12 3 pm','15:00'],
  ['Ana 15/12 10:30 am','10:30'],
  ['Reunión 15/12 12 pm','12:00'],
  ['Turno 15/12 12 am','00:00'],
  ['Juan 15/12 a las 4 de la tarde','16:00'],
  ['Ana 15/12 9 de la mañana','09:00'],
  ['Cena 15/12 8:30 de la noche','20:30'],
  ['Almuerzo 15/12 mediodía','12:00'],
  ['Cierre 15/12 medianoche','00:00']
 ];
 for(const [input,expectedTime] of cases){
  const r=parseReminder(input,now);
  assert.ok(r,input);
  assert.equal(r.time,expectedTime,input);
  assert.equal(r.allDay,false,input);
  assert.ok(calendarDraftIsValid(r),input);
 }
});

test('rangos horarios sin minutos y mixtos',()=>{
 const r1=parseReminder('Taller 15/12 de 15 a 17 hrs',now);
 assert.equal(r1.time,'15:00');
 assert.equal(r1.endTime,'17:00');
 assert.equal(r1.title,'Taller');

 const r2=parseReminder('Juan 15/12 14 a 16',now);
 assert.equal(r2.time,'14:00');
 assert.equal(r2.endTime,'16:00');
 assert.equal(r2.title,'Juan');

 const r3=parseReminder('Reunión 15/12 15:00 - 17:00',now);
 assert.equal(r3.time,'15:00');
 assert.equal(r3.endTime,'17:00');
 assert.equal(r3.title,'Reunión');

 const r4=parseReminder('Ana 15/12 de 9 a 10:30',now);
 assert.equal(r4.time,'09:00');
 assert.equal(r4.endTime,'10:30');
 assert.equal(r4.title,'Ana');

 const r5=parseReminder('Taller 15/12 de 3 a 5 pm',now);
 assert.equal(r5.time,'15:00');
 assert.equal(r5.endTime,'17:00');
});

test('normalización OCR segura solo dentro de fecha y hora',()=>{
 const r1=parseReminder('Juan 15/12 18:3O',now);
 assert.ok(r1);
 assert.equal(r1.date,'2026-12-15');
 assert.equal(r1.time,'18:30');
 assert.equal(r1.title,'Juan');

 const r2=parseReminder('Mecánico l5/12 09:OO',now);
 assert.ok(r2);
 assert.equal(r2.date,'2026-12-15');
 assert.equal(r2.time,'09:00');
 assert.equal(r2.title,'Mecánico');

 const r3=autoReminderCandidate('Taller l5/12 18:3O',{now});
 assert.ok(r3);
 assert.equal(r3.date,'2026-12-15');
 assert.equal(r3.time,'18:30');
 assert.equal(r3.title,'Taller');

 // No corrompe palabras normales con O/l
 const r4=parseReminder('Olivia Molina 15/12 09:00',now);
 assert.equal(r4.title,'Olivia Molina');
});

test('extrae ubicación sin contaminar el título y mantiene default vacío',()=>{
 const base=parseReminder('Juan 15/12 18:00',now);
 assert.equal(base.location,'');

 const cases=[
  ['Reunión apoderados 15/12 18:00 Sala 4','Reunión apoderados','Sala 4'],
  ['Juan 15/12 16:00 en Oficina Central','Juan','Oficina Central'],
  ['Acto 20/12 10:00 Colegio San Juan','Acto','Colegio San Juan'],
  ['Ana 15/12 11:00 por Zoom','Ana','Zoom'],
  ['Taller 15/12 15:00 Google Meet','Taller','Google Meet'],
  ['Entrevista 15/12 12:00 Meet','Entrevista','Meet'],
  ['Capacitación 15/12 14:00 Online','Capacitación','Online'],
  ['Control 15/12 09:00 Presencial','Control','Presencial']
 ];
 for(const [input,expectedTitle,expectedLoc] of cases){
  const r=parseReminder(input,now);
  assert.ok(r,input);
  assert.equal(r.title,expectedTitle,input);
  assert.equal(r.location,expectedLoc,input);
 }
});

test('extrae recurrencia sin contaminar el título y mantiene default null',()=>{
 const base=parseReminder('Juan 15/12 18:00',now);
 assert.equal(base.recurrence,null);

 const cases=[
  ['Juan 15/12 18:00 todos los lunes','WEEKLY','todos los lunes','Juan'],
  ['Taller 15/12 16:00 cada martes','WEEKLY','cada martes','Taller'],
  ['Reunión 15/12 10:00 semanal','WEEKLY','semanal','Reunión'],
  ['Pago arriendo 05/12 09:00 mensual','MONTHLY','mensual','Pago arriendo'],
  ['Kinesiología 15/12 08:00 todos los días','DAILY','todos los días','Kinesiología']
 ];
 for(const [input,freq,label,expectedTitle] of cases){
  const r=parseReminder(input,now);
  assert.ok(r,input);
  assert.deepEqual(r.recurrence,{freq,label},input);
  assert.equal(r.title,expectedTitle,input);
 }
});

test('cero falsos positivos con matemática y stop-words genéricos',()=>{
 const blocked=[
  'Resolver 15/12 18:00',
  'Ejercicio 15/12 18:00',
  'Calcular 15/12 + 3 = 18',
  'Juan 15/12 18:00 = 4',
  'Fracción 15/12 10:00',
  'Fecha 15/12 18:00',
  'Día 15/12 18:00',
  'Hoy 15/12 18:00',
  'Mañana 15/12 18:00',
  'Pendiente 15/12 18:00',
  'Hora 15/12 18:00',
  'Lunes 15/12 18:00',
  'Diciembre 15/12 18:00',
  'Dic 15/12 18:00',
  '20 dic 10:30'
 ];
 for(const sample of blocked){
  assert.equal(autoReminderCandidate(sample,{now}),null,sample);
 }
 assert.equal(autoReminderCandidate('Juan 15/12 18:00',{now,mathMode:true}),null);
 assert.deepEqual(extractNaturalMeetings('Ejercicio\n15/12\n18:00',{now}),[]);
 assert.deepEqual(extractNaturalMeetings('Juan\n15/12\n18:00\n2+2=4',{now}),[]);
});
