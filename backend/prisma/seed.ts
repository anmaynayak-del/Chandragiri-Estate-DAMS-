import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Starting database seeding...');

  // Seeding must never erase an existing estate.
  const [users, farms, workersCount, attendance, payments] = await Promise.all([
    prisma.user.count(), prisma.farm.count(), prisma.worker.count(),
    prisma.attendanceRecord.count(), prisma.payment.count(),
  ]);
  if (users + farms + workersCount + attendance + payments > 0) {
    throw new Error('Database already contains records. Seeding is only allowed on an empty database.');
  }

  const now = Date.now();

  // 1. Seed Users
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || randomBytes(18).toString('base64url');
  const userPassword = process.env.SEED_USER_PASSWORD || randomBytes(18).toString('base64url');
  const adminPasswordHash = await bcrypt.hash(adminPassword, 10);
  const userPasswordHash = await bcrypt.hash(userPassword, 10);

  const adminUser = await prisma.user.create({
    data: {
      id: 'u_admin',
      username: 'admin',
      password_hash: adminPasswordHash,
      role: 'admin',
      account_type: 'normal',
      permissions: JSON.stringify({
        manage_workers: true,
        record_attendance: true,
        manage_farms: true,
        view_reports: true,
        manage_users: true,
      }),
      language: 'en',
      theme: 'estate-green',
      created_at: now,
      updated_at: now,
    },
  });

  const standardUser = await prisma.user.create({
    data: {
      id: 'u_user',
      username: 'user',
      password_hash: userPasswordHash,
      role: 'user',
      account_type: 'normal',
      permissions: JSON.stringify({
        manage_workers: true,
        record_attendance: true,
        manage_farms: true,
        view_reports: true,
        manage_users: false,
      }),
      language: 'en',
      theme: 'estate-green',
      created_at: now,
      updated_at: now,
    },
  });

  console.log('✅ Users created: admin and user');

  console.log(`Initial admin password: ${adminPassword}`);
  console.log(`Initial user password: ${userPassword}`);

  // 2. Seed Farms
  const farm1 = await prisma.farm.create({
    data: {
      id: 'farm_hill_01',
      name: 'Chandragiri Hill Estate (North Division)',
      location: 'Coorg / Madikeri Hills',
      created_by: adminUser.username,
      created_at: now - 86400000 * 30,
      updated_at: now,
    },
  });

  const farm2 = await prisma.farm.create({
    data: {
      id: 'farm_valley_02',
      name: 'Chandragiri Valley Estate (South Division)',
      location: 'Somwarpet Foothills',
      created_by: adminUser.username,
      created_at: now - 86400000 * 25,
      updated_at: now,
    },
  });

  const farm3 = await prisma.farm.create({
    data: {
      id: 'farm_river_03',
      name: 'Riverbank Plantation (Block C)',
      location: 'Kushalnagar River Belt',
      created_by: adminUser.username,
      created_at: now - 86400000 * 15,
      updated_at: now,
    },
  });

  console.log('✅ Farms created: 3 estate divisions');

  // 3. Seed Workers
  const workerData = [
    { name: 'Ramesh Kumar', role: 'Supervisor', wage: 650, ot: 100, phone: '9845112233', loan: 2000, paid: 13000 },
    { name: 'Suresh Gowda', role: 'Field Worker', wage: 500, ot: 80, phone: '9845223344', loan: 0, paid: 10000 },
    { name: 'Manjunath B.', role: 'Pruning Specialist', wage: 550, ot: 90, phone: '9845334455', loan: 1500, paid: 11000 },
    { name: 'Lakshmi Devi', role: 'Coffee Plucker', wage: 480, ot: 75, phone: '9845445566', loan: 500, paid: 9600 },
    { name: 'Parvathi K.', role: 'Coffee Plucker', wage: 480, ot: 75, phone: '9845556677', loan: 0, paid: 9600 },
    { name: 'Anand Rao', role: 'Irrigation & Pump Operator', wage: 580, ot: 85, phone: '9845667788', loan: 3000, paid: 11600 },
    { name: 'Basavaraj Patil', role: 'Tractor Driver', wage: 600, ot: 90, phone: '9845778899', loan: 1000, paid: 12000 },
    { name: 'Devendra Naik', role: 'Field Worker', wage: 500, ot: 80, phone: '9845889900', loan: 0, paid: 10000 },
    { name: 'Gowramma M.', role: 'Coffee Plucker', wage: 480, ot: 75, phone: '9845990011', loan: 1200, paid: 8500 },
    { name: 'Chethan Shetty', role: 'Store Keeper', wage: 620, ot: 95, phone: '9845001122', loan: 0, paid: 12400 },
  ];

  const workers = [];
  for (let i = 0; i < workerData.length; i++) {
    const w = workerData[i];
    const worker = await prisma.worker.create({
      data: {
        id: `w_${i + 1}`,
        name: w.name,
        role: w.role,
        daily_wage: w.wage,
        overtime_charge: w.ot,
        phone: w.phone,
        loan_amount: w.loan,
        paid_amount: w.paid,
        is_active: true,
        created_by: adminUser.username,
        created_at: now - 86400000 * 20,
        updated_at: now,
      },
    });
    workers.push(worker);
  }

  console.log(`✅ Workers created: ${workers.length} workforce staff`);

  // 4. Seed Attendance Records (Today and past 2 days)
  const today = new Date().toISOString().split('T')[0];
  const yesterday = new Date(Date.now() - 86400000).toISOString().split('T')[0];
  const dayBefore = new Date(Date.now() - 86400000 * 2).toISOString().split('T')[0];

  const dates = [dayBefore, yesterday, today];
  const statuses = ['1', '1', '1', '0.5', 'OT', '1', '1', '0', '1', '1'];

  for (const date of dates) {
    for (let i = 0; i < workers.length; i++) {
      const status = statuses[(i + dates.indexOf(date)) % statuses.length];
      const farmId = i < 5 ? farm1.id : farm2.id;
      await prisma.attendanceRecord.create({
        data: {
          id: `att_${date}_${farmId}_${workers[i].id}`,
          date,
          farm_id: farmId,
          worker_id: workers[i].id,
          status,
          recorded_by: adminUser.username,
          created_at: now,
          updated_at: now,
        },
      });
    }
  }

  console.log('✅ Attendance seeded for recent dates');

  // 5. Seed Payments
  await prisma.payment.create({
    data: {
      id: 'pay_001',
      worker_id: workers[0].id,
      amount: 4500,
      type: 'wage',
      date: yesterday,
      notes: 'Weekly wage disbursement',
      recorded_by: adminUser.username,
      created_at: now - 86400000,
    },
  });

  await prisma.payment.create({
    data: {
      id: 'pay_002',
      worker_id: workers[2].id,
      amount: 1500,
      type: 'advance_loan',
      date: yesterday,
      notes: 'Festival advance loan',
      recorded_by: adminUser.username,
      created_at: now - 86400000,
    },
  });

  await prisma.payment.create({
    data: {
      id: 'pay_003',
      worker_id: workers[5].id,
      amount: 3000,
      type: 'advance_loan',
      date: dayBefore,
      notes: 'Medical emergency advance',
      recorded_by: adminUser.username,
      created_at: now - 86400000 * 2,
    },
  });

  console.log('✅ Sample payments recorded');

  // 6. Seed Initial Audit Logs
  await prisma.auditLog.create({
    data: {
      id: 'log_001',
      user_id: adminUser.id,
      username: adminUser.username,
      action_type: 'SYSTEM_INIT',
      action_description: 'Database initialized with seed data',
      details: JSON.stringify({ farms: 3, workers: workers.length }),
      ip_address: '127.0.0.1',
      user_agent: 'System Seeder',
      created_at: now,
    },
  });

  console.log('🎉 Seeding successfully completed!');
}

main()
  .catch((e) => {
    console.error('❌ Seeding error:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
