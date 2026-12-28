'use strict';

// Sensor history: start, end, duration and code of each sensor, with a text to
// send to the manufacturer's customer service (SAC) when one ended early.

var sensors = {
  name: 'sensors'
  , label: 'Sensores'
  , pluginType: 'report'
};

function init () {
  return sensors;
}

module.exports = init;

var STATUS = {
  active: 'Em uso'
  , ended: 'Encerrado'
  , uncertain: 'Fim incerto'
  , 'no-readings': 'Sem leituras'
};

function formatDate (value) {
  return value ? new Date(value).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—';
}

function formatDuration (hours) {
  if (hours === null || hours === undefined) return '—';
  var total = Math.floor(hours);
  return Math.floor(total / 24) + ' dias e ' + (total % 24) + ' h';
}

sensors.sacText = function sacText (sensor, expectedDays) {
  var lines = [
    'Sensor FreeStyle Libre'
    , 'Código (número de série): ' + (sensor.code || 'não registrado')
    , 'Início: ' + formatDate(sensor.startedAt)
    , 'Término (última leitura recebida): ' + formatDate(sensor.endedAt)
    , 'Tempo de uso: ' + formatDuration(sensor.durationHours)
    , 'Duração esperada: ' + expectedDays + ' dias'
  ];
  if (sensor.endedEarly) {
    lines.push('Encerrou antes do prazo: faltaram ' + formatDuration(expectedDays * 24 - sensor.durationHours));
  }
  return lines.join('\n');
};

sensors.html = function html (client) {
  $(document).off('click.sensors').on('click.sensors', '#sensors-load', function onLoad () {
    load(client);
  });
  return '<h2>Sensores</h2>' +
    '<p><label>Duração esperada <select id="sensors-expected">' +
    '<option value="14">14 dias</option><option value="15">15 dias</option></select></label> ' +
    '<label>Período <select id="sensors-days">' +
    '<option value="90">3 meses</option><option value="180" selected>6 meses</option>' +
    '<option value="365">1 ano</option></select></label> ' +
    '<button type="button" id="sensors-load">Mostrar sensores</button></p>' +
    '<p>O término é a última leitura que chegou ao Nightscout. Se o envio falhou perto do fim, ' +
    'o sensor pode ter durado mais: confira no app do Libre antes de abrir o chamado.</p>' +
    '<p id="sensors-message" role="status"></p>' +
    '<div id="sensors-list"></div>' +
    '<textarea id="sensors-text" rows="8" readonly aria-label="Texto para o SAC" style="display:none"></textarea>';
};

sensors.css =
  '#sensors-list { overflow-x: auto; }' +
  '#sensors-list table { border-collapse: collapse; }' +
  '#sensors-list th, #sensors-list td { padding: 6px 10px; text-align: left; border: 1px solid #888; }' +
  '#sensors-list .sensors-early { font-weight: bold; }' +
  '#sensors-text { width: 100%; max-width: 500px; margin-top: 12px; }';

// The history does not depend on the days picked for the other reports.
sensors.report = function report () {};

function load (client) {
  var message = $('#sensors-message').text('Carregando…');
  $('#sensors-list').empty();
  $('#sensors-text').hide();
  $.ajax('/api/v1/sensors?days=' + $('#sensors-days').val() + '&expectedDays=' + $('#sensors-expected').val(), {
    headers: client.headers()
    , cache: false
  }).done(function onDone (result) {
    message.text(result.sensors.length ? '' : 'Nenhum início de sensor registrado neste período.');
    if (result.sensors.length) render(result);
  }).fail(function onFail (xhr) {
    message.text(xhr.status === 401 ? 'Sem permissão. Entre com sua senha ou token e tente de novo.' :
      'Não foi possível carregar os sensores. Tente de novo.');
  });
}

function render (result) {
  var table = $('<table>');
  var head = $('<tr>').appendTo($('<thead>').appendTo(table));
  ['Código', 'Início', 'Término', 'Duração', 'Situação', 'SAC'].forEach(function addHead (title) {
    head.append($('<th scope="col">').text(title));
  });
  var body = $('<tbody>').appendTo(table);

  result.sensors.forEach(function addRow (sensor) {
    var status = STATUS[sensor.status] + (sensor.endedEarly ? ' antes do prazo' : '');
    var statusCell = $('<td>').text(status).toggleClass('sensors-early', sensor.endedEarly);
    if (sensor.status === 'uncertain') {
      statusCell.append($('<div>').text('Há leituras além do prazo, então a troca seguinte não foi registrada. ' +
        'Registre-a no Careportal (Troca de sensor / CGM Sensor Insert) com a data e o código.'));
      if (sensor.possibleChanges.length) {
        var list = $('<ul>');
        sensor.possibleChanges.forEach(function addGap (gap) {
          list.append($('<li>').text(formatDate(gap.from) + ' até ' + formatDate(gap.to)));
        });
        statusCell.append($('<details>').append($('<summary>').text('Pausas que podem ser trocas'), list));
      }
    }
    var action = $('<td>');
    if (sensor.status === 'ended') {
      action.append($('<button type="button">').text('Copiar texto').on('click', function onCopy () {
        copy(sensors.sacText(sensor, result.expectedDays));
      }));
    }
    $('<tr>').append(
      $('<td>').text(sensor.code || 'Não registrado')
      , $('<td>').text(formatDate(sensor.startedAt))
      , $('<td>').text(formatDate(sensor.endedAt))
      , $('<td>').text(formatDuration(sensor.durationHours))
      , statusCell
      , action
    ).appendTo(body);
  });
  $('#sensors-list').empty().append(table);
}

function copy (text) {
  var message = $('#sensors-message');
  $('#sensors-text').val(text).show().trigger('select');
  function manual () {
    message.text('Selecione e copie o texto abaixo da tabela.');
  }
  if (!navigator.clipboard) return manual();
  navigator.clipboard.writeText(text).then(function onCopied () {
    message.text('Texto copiado.');
  }, manual);
}
