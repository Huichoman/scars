export const validEntry = {
  id: 'node-permission-network-before-25',
  tool: 'node',
  symptom: 'HTTP request succeeds under node --permission',
  cause: 'Before Node.js 25 the permission model does not restrict network access.',
  fix: 'Use Node.js 25 or newer: network is then denied unless --allow-net is passed.',
  trust: 'verified',
  updated: '2026-12-05',
};
