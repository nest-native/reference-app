#!/usr/bin/env node
// The security gate: `npm audit` must report no high or critical advisory.
//
// A waiver below lets one advisory through while no fixed version a dependent
// accepts exists. Every waiver names the package, why it cannot reach the
// running app, and an expiry date; an expired waiver fails the gate, and so
// does a waived package that stops being an optional, install-time-only
// dependency, or that no longer needs the waiver.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const WAIVERS = [
  {
    name: 'tar',
    expires: '2027-01-06',
    reason:
      'Only @mapbox/node-pre-gyp and @confluentinc/kafka-javascript use it, at install time, to unpack the ' +
      "Kafka client's prebuilt binary from Confluent's GitHub release. Every fixed tar is 8.x, and tar 8 " +
      'breaks node-pre-gyp 2.0.x (which requires ^7), so the client would silently not install.',
  },
];

function audit() {
  try {
    return execFileSync('npm', ['audit', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    // npm audit exits non-zero when it finds anything; the report is still on stdout.
    if (error.stdout) return error.stdout;
    throw error;
  }
}

const report = JSON.parse(audit());
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
const today = new Date().toISOString().slice(0, 10);
const failures = [];

const blocking = Object.values(report.vulnerabilities ?? {}).filter(v => v.severity === 'high' || v.severity === 'critical');
for (const vulnerability of blocking) {
  const waiver = WAIVERS.find(w => w.name === vulnerability.name);
  if (!waiver) {
    failures.push(`${vulnerability.name}: ${vulnerability.severity} advisory, no waiver`);
    continue;
  }
  if (today > waiver.expires) {
    failures.push(`${waiver.name}: the waiver expired on ${waiver.expires}; check for a fix and renew or remove it`);
    continue;
  }
  const installed = Object.entries(lock.packages).filter(([path]) => path.endsWith(`node_modules/${waiver.name}`));
  const reachable = installed.filter(([, entry]) => !entry.optional);
  if (reachable.length > 0) {
    failures.push(`${waiver.name}: the waiver covers an optional dependency only, but ${reachable.map(([p]) => p).join(', ')} is not optional`);
    continue;
  }
  console.log(`Waived until ${waiver.expires}: ${waiver.name} (${vulnerability.severity}). ${waiver.reason}`);
}

for (const waiver of WAIVERS) {
  if (!blocking.some(v => v.name === waiver.name)) {
    failures.push(`${waiver.name}: no high or critical advisory left; remove its waiver`);
  }
}

if (failures.length > 0) {
  console.error(`Security audit failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('Security audit passed: no unwaived high or critical advisory.');
