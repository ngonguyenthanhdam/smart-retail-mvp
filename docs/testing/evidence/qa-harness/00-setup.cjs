const { req, login, sql } = require('./lib.cjs');
(async () => {
  const admin = await login('qa.admin', process.env.QA_ADMIN_PASSWORD);
  const loc = Object.fromEntries(sql("select code,id from locations").split('\n').map((l) => l.split('\t')));
  const users = [
    ['qa_mgr_a', 'STORE_MANAGER', 'FC-ST01'], ['qa_staff_a', 'STAFF', 'FC-ST01'], ['qa_staff_a2', 'STAFF', 'FC-ST01'],
    ['qa_mgr_b', 'STORE_MANAGER', 'FC-ST02'], ['qa_staff_b', 'STAFF', 'FC-ST02'], ['qa_staff_c', 'STAFF', 'FC-ST03'],
  ];
  for (const [username, role, code] of users) {
    const r = await req('POST', '/users', { cookie: admin.cookie, body: { username, password: process.env.QA_PASSWORD, email: `${username}@retailsense.test`, fullName: `QA ${username}`, role, locationId: loc[code] } });
    console.log(username, r.status, r.status >= 300 ? JSON.stringify(r.body) : '');
  }
  for (const n of [1, 2]) {
    const r = await req('POST', '/auth/register', { body: { fullName: `QA Khach ${n}`, email: `qa.customer${n}@retailsense.test`, phone: `090000000${n}`, password: process.env.QA_PASSWORD, confirmPassword: process.env.QA_PASSWORD } });
    console.log('customer', n, r.status, r.status >= 300 ? JSON.stringify(r.body) : r.body.username);
  }
})();
