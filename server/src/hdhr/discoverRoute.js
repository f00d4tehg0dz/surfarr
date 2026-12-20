'use strict';

// GET /discover.json
// The HDHomeRun identity endpoint. Plex/Jellyfin fetch this after SSDP
// discovery to confirm device type, tuner count, and lineup URL.

const express = require('express');
const router = express.Router();
const config = require('../config');
const { getDb } = require('../db/lowdb');

router.get('/discover.json', (req, res) => {
  const db = getDb();
  const settings = db.data.settings;
  const baseUrl = config.getAdvertiseUrl(config.port);

  res.json({
    FriendlyName: settings.deviceName || config.deviceName,
    Manufacturer: 'Silicondust',
    ModelNumber: 'HDTC-2US',
    FirmwareName: 'hdhomerun4_atsc',
    TunerCount: settings.tunerCount || config.tunerCount,
    FirmwareVersion: '20190621',
    DeviceID: config.deviceId,
    DeviceAuth: '',
    BaseURL: `${baseUrl}`,
    LineupURL: `${baseUrl}/lineup.json`,
  });
});

// The UPnP description of the tuner. The discovery broadcast (ssdp.js) points
// here: anything that follows it expects this XML, as a real HDHomeRun serves.
const xml = (v) => String(v == null ? '' : v).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

function deviceXml({ baseUrl, name, deviceId }) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<root xmlns="urn:schemas-upnp-org:device-1-0">',
    '  <specVersion><major>1</major><minor>0</minor></specVersion>',
    `  <URLBase>${xml(baseUrl)}</URLBase>`,
    '  <device>',
    '    <deviceType>urn:schemas-upnp-org:device:MediaServer:1</deviceType>',
    `    <friendlyName>${xml(name)}</friendlyName>`,
    '    <manufacturer>Silicondust</manufacturer>',
    '    <modelName>HDTC-2US</modelName>',
    '    <modelNumber>HDTC-2US</modelNumber>',
    `    <serialNumber>${xml(deviceId)}</serialNumber>`,
    `    <UDN>uuid:${xml(deviceId)}</UDN>`,
    '  </device>',
    '</root>',
    '',
  ].join('\n');
}

router.get('/device.xml', (req, res) => {
  const settings = getDb().data.settings;
  res.type('application/xml').send(deviceXml({
    baseUrl: config.getAdvertiseUrl(config.port),
    name: settings.deviceName || config.deviceName,
    deviceId: config.deviceId,
  }));
});

module.exports = router;
module.exports.deviceXml = deviceXml;
