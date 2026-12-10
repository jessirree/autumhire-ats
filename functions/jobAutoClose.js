/**
 * JA-7 (Wave I batch I6.5): the daily schedule for the job auto-close.
 * The logic is in jobAutoCloseCore.js (tested without the Functions SDK).
 */
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { TIME_ZONE, closeExpiredJobs } = require('./jobAutoCloseCore');

// 00:15 every day in Nairobi: the first run after each closing day ends.
const closeExpiredJobsDaily = onSchedule(
  { schedule: '15 0 * * *', timeZone: TIME_ZONE },
  async () => {
    const { getFirestore } = require('firebase-admin/firestore');
    await closeExpiredJobs(getFirestore(), new Date());
  }
);

module.exports = { closeExpiredJobsDaily };
