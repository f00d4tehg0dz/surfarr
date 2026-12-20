'use strict';

// How Plex, Jellyfin and Emby find the tuner on the network: the HDHomeRun
// UDP discovery packets and the SSDP announcements.

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const dgram = require('dgram');
const d = require('../src/hdhr/discovery');
const ssdp = require('../src/hdhr/ssdp');

test('crc32 is the standard one', () => {
  assert.equal(d.crc32(Buffer.from('123456789')), 0xcbf43926);
  assert.equal(d.crc32(Buffer.alloc(0)), 0);
  const random = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 37) & 0xff));
  assert.equal(d.crc32(random), zlib.crc32(random));
});

test('a discover request round-trips', () => {
  const pkt = d.parsePacket(d.buildDiscoverRequest());
  assert.equal(pkt.type, d.TYPE_DISCOVER_REQ);
  assert.equal(pkt.tags.get(d.TAG_DEVICE_TYPE).readUInt32BE(0), 0xffffffff);
  assert.equal(pkt.tags.get(d.TAG_DEVICE_ID).readUInt32BE(0), 0xffffffff);
});

test('the reply carries the device id, tuner count and where to find the lineup', () => {
  const reply = d.buildDiscoverReply({ deviceId: '1234ABCD', baseUrl: 'http://192.168.1.50:5004', lineupUrl: 'http://192.168.1.50:5004/lineup.json', tunerCount: 4 });
  const pkt = d.parsePacket(reply);
  assert.equal(pkt.type, d.TYPE_DISCOVER_RPY);
  assert.equal(pkt.tags.get(d.TAG_DEVICE_TYPE).readUInt32BE(0), 1, 'a tuner');
  assert.equal(pkt.tags.get(d.TAG_DEVICE_ID).readUInt32BE(0), 0x1234abcd);
  assert.equal(pkt.tags.get(d.TAG_TUNER_COUNT)[0], 4);
  assert.equal(pkt.tags.get(d.TAG_BASE_URL).toString(), 'http://192.168.1.50:5004');
  assert.equal(pkt.tags.get(d.TAG_LINEUP_URL).toString(), 'http://192.168.1.50:5004/lineup.json');
  // Odd settings still make a packet a client can read
  const odd = d.parsePacket(d.buildDiscoverReply({ deviceId: 'not hex!', baseUrl: 'http://h', lineupUrl: 'http://h/l', tunerCount: 9999 }));
  assert.equal(odd.tags.get(d.TAG_DEVICE_ID).readUInt32BE(0), 0xe);
  assert.equal(odd.tags.get(d.TAG_TUNER_COUNT)[0], 255);
  assert.equal(d.parsePacket(d.buildDiscoverReply({ deviceId: '', baseUrl: 'http://h', lineupUrl: 'http://h/l', tunerCount: 0 })).tags.get(d.TAG_TUNER_COUNT)[0], 1);
});

test('values over 127 bytes use the two-byte length', () => {
  const long = `http://tv.example/${'a'.repeat(300)}`;
  const pkt = d.parsePacket(d.buildDiscoverReply({ deviceId: '1', baseUrl: long, lineupUrl: `${long}/lineup.json`, tunerCount: 2 }));
  assert.equal(pkt.tags.get(d.TAG_BASE_URL).toString(), long);
  assert.equal(pkt.tags.get(d.TAG_LINEUP_URL).toString(), `${long}/lineup.json`);
});

test('damaged or foreign packets are dropped, never thrown on', () => {
  const good = d.buildDiscoverRequest();
  const flipped = Buffer.from(good);
  flipped[5] ^= 0xff;
  assert.equal(d.parsePacket(flipped), null, 'the checksum no longer matches');
  assert.equal(d.parsePacket(good.subarray(0, good.length - 1)), null, 'cut short');
  assert.equal(d.parsePacket(Buffer.alloc(3)), null);
  assert.equal(d.parsePacket(null), null);
  assert.equal(d.parsePacket(Buffer.from('M-SEARCH * HTTP/1.1\r\n\r\n')), null);
  // A length that claims more than is there
  const lying = Buffer.from(good);
  lying.writeUInt16BE(5000, 2);
  assert.equal(d.parsePacket(lying), null);
  for (let i = 0; i < 200; i++) {
    const junk = Buffer.from(Array.from({ length: 4 + ((i * 7) % 60) }, (_, k) => (i * 31 + k * 17) & 0xff));
    assert.doesNotThrow(() => d.parsePacket(junk));
  }
});

test('the responder answers a broadcast, and only one meant for it', async () => {
  // Stand the real responder up on a free port instead of UDP 65001
  const realBind = dgram.Socket.prototype.bind;
  let port;
  dgram.Socket.prototype.bind = function (p, cb) {
    return realBind.call(this, 0, '127.0.0.1', () => {
      port = this.address().port;
      if (cb) cb();
    });
  };
  const saved = console.log;
  console.log = () => {};
  let socket;
  try {
    socket = d.initHdhrDiscovery({ baseUrl: 'http://192.168.1.50:5004', getDeviceId: () => '1234ABCD', getTunerCount: () => 3 });
    await new Promise((r) => socket.once('listening', r));
  } finally {
    dgram.Socket.prototype.bind = realBind;
    console.log = saved;
  }
  const client = dgram.createSocket('udp4');
  const ask = (buf) => new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 400);
    client.once('message', (msg) => {
      clearTimeout(timer);
      resolve(d.parsePacket(msg));
    });
    client.send(buf, port, '127.0.0.1');
  });
  try {
    const reply = await ask(d.buildDiscoverRequest());
    assert.equal(reply.type, d.TYPE_DISCOVER_RPY);
    assert.equal(reply.tags.get(d.TAG_TUNER_COUNT)[0], 3);
    assert.equal(reply.tags.get(d.TAG_LINEUP_URL).toString(), 'http://192.168.1.50:5004/lineup.json');
    assert.equal(await ask(Buffer.from('not a packet at all')), null, 'junk gets no answer');
    assert.equal(await ask(d.buildDiscoverReply({ deviceId: '1', baseUrl: 'x', lineupUrl: 'y', tunerCount: 1 })), null, 'neither does another tuner\'s reply');
  } finally {
    client.close();
    socket.close();
  }
});

test('SSDP announcements point at the tuner', () => {
  const alive = ssdp.buildNotifyAlive('http://192.168.1.50:5004', '1234ABCD');
  assert.match(alive, /^NOTIFY \* HTTP\/1\.1\r\n/);
  assert.match(alive, /\r\nHOST: 239\.255\.255\.250:1900\r\n/);
  assert.match(alive, /\r\nLOCATION: http:\/\/192\.168\.1\.50:5004\/device\.xml\r\n/);
  assert.match(alive, /\r\nNTS: ssdp:alive\r\n/);
  assert.match(alive, /\r\nUSN: uuid:1234ABCD::urn:schemas-upnp-org:device:MediaServer:1\r\n/);
  assert.ok(alive.endsWith('\r\n\r\n'), 'a blank line ends the message');
  const found = ssdp.buildSearchResponse('http://192.168.1.50:5004', '1234ABCD');
  assert.match(found, /^HTTP\/1\.1 200 OK\r\n/);
  assert.match(found, /\r\nST: urn:schemas-upnp-org:device:MediaServer:1\r\n/);
  assert.match(found, /\r\nLOCATION: http:\/\/192\.168\.1\.50:5004\/device\.xml\r\n/);
  assert.ok(found.endsWith('\r\n\r\n'));
});

test('device.xml describes the same device the announcements name', () => {
  const { deviceXml } = require('../src/hdhr/discoverRoute');
  const out = deviceXml({ baseUrl: 'http://192.168.1.50:5004', name: 'Den TV & "Retro" <1>', deviceId: '1234ABCD' });
  assert.match(out, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<root xmlns="urn:schemas-upnp-org:device-1-0">/);
  assert.match(out, /<URLBase>http:\/\/192\.168\.1\.50:5004<\/URLBase>/);
  assert.match(out, /<deviceType>urn:schemas-upnp-org:device:MediaServer:1<\/deviceType>/);
  assert.match(out, /<friendlyName>Den TV &amp; &quot;Retro&quot; &lt;1&gt;<\/friendlyName>/, 'a name cannot break the XML');
  assert.match(out, /<UDN>uuid:1234ABCD<\/UDN>/);
  // The id in the description is the one in the announcement's USN
  assert.match(ssdp.buildNotifyAlive('http://192.168.1.50:5004', '1234ABCD'), /USN: uuid:1234ABCD::/);
  // Every tag that opens closes
  const open = (out.match(/<[a-zA-Z]+[ >]/g) || []).length;
  const close = (out.match(/<\/[a-zA-Z]+>/g) || []).length;
  assert.equal(open, close);
});
