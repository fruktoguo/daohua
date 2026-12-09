import test from 'node:test'
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const repoRoot = process.cwd()
const mailOut = path.join(tmpdir(), `daohua-r31-mail-${Date.now()}.mjs`)
const checkinOut = path.join(tmpdir(), `daohua-r31-checkin-${Date.now()}.mjs`)

await Promise.all([
  build({
    entryPoints: [path.resolve(repoRoot, 'frontend/src/game/mailStore.ts')],
    bundle: true,
    format: 'esm',
    outfile: mailOut,
    logLevel: 'error',
    define: { 'import.meta.env': '{"VITE_APP_VERSION":"dev"}' },
    plugins: [
      {
        name: 'mock-r31-mail',
        setup(b) {
          b.onResolve({ filter: /\/i18n($|\/)/ }, args => ({ path: args.path, namespace: 'mock-i18n' }))
          b.onLoad({ filter: /.*/, namespace: 'mock-i18n' }, () => ({
            contents: 'export const getT = () => (k) => k; export const useT = () => (k) => k; export const hasTranslation = () => false; export const useI18nStore = { getState: () => ({ locale: "zh-CN" }) };',
            loader: 'js',
          }))
          b.onResolve({ filter: /\/network\/apiClient$/ }, args => ({ path: args.path, namespace: 'mock-api' }))
          b.onLoad({ filter: /.*/, namespace: 'mock-api' }, () => ({
            contents: `
              export let nextDetailSummaryUnread = 2;
              export let claimMailDelay = null;
              export const setNextDetailSummaryUnread = (n) => { nextDetailSummaryUnread = n; };
              export const setClaimMailDelay = (p) => { claimMailDelay = p; };
              export const fetchMailList = async () => ({
                mails: [{
                  mailKey: 'p:only',
                  kind: 'personal',
                  title: '唯一未读',
                  senderName: '道化司',
                  createdAt: '2026-12-10T00:00:00Z',
                  expiresAt: null,
                  hasAttachments: true,
                  isRead: false,
                  isClaimed: false,
                  onlyExistingPlayers: true,
                  attachments: [{ itemId: 'item.gongde', quantity: 100 }],
                }],
                summary: { unreadCount: 1, claimableCount: 1, forceRedDot: false },
              });
              export const fetchMailDetail = async (mailKey) => ({
                mail: {
                  mailKey,
                  kind: 'personal',
                  title: '唯一未读',
                  senderName: '道化司',
                  body: '{{item:item.gongde|功德|100}}',
                  createdAt: '2026-12-10T00:00:00Z',
                  expiresAt: null,
                  hasAttachments: true,
                  isRead: true,
                  isClaimed: false,
                  onlyExistingPlayers: true,
                  attachments: [{ itemId: 'item.gongde', quantity: 100 }],
                },
                summary: { unreadCount: nextDetailSummaryUnread, claimableCount: 1, forceRedDot: false },
              });
              export const claimMailAttachments = async (mailKey) => {
                if (claimMailDelay) await claimMailDelay;
                return {
                  claimedMailKeys: [mailKey],
                  grantedAttachments: [{ itemId: 'item.gongde', quantity: 100 }],
                  summary: { unreadCount: 0, claimableCount: 0, forceRedDot: false },
                };
              };
              export const claimAllMailAttachments = async () => ({ claimedMailKeys: [], grantedAttachments: [], summary: { unreadCount: 0, claimableCount: 0 } });
              export const deleteMail = async () => ({ deletedMailKeys: [], skippedUnclaimedCount: 0, summary: { unreadCount: 0, claimableCount: 0 } });
              export const deleteReadMails = async () => ({ deletedMailKeys: [], skippedUnclaimedCount: 0, summary: { unreadCount: 0, claimableCount: 0 } }); export const requestJson = async () => ({}); export const fetchCheckinStatus = async () => ({}); export const claimDailyCheckin = async () => ({});
              export const resolveApiErrorMessage = (_err, _map, fallback) => fallback;
            `,
            loader: 'js',
          }))
        },
      },
    ],
  }),
  build({
    entryPoints: [path.resolve(repoRoot, 'frontend/src/game/checkinStore.ts')],
    bundle: true,
    format: 'esm',
    outfile: checkinOut,
    logLevel: 'error',
    define: { 'import.meta.env': '{"VITE_APP_VERSION":"dev"}' },
    plugins: [
      {
        name: 'mock-r31-checkin',
        setup(b) {
          b.onResolve({ filter: /\/i18n($|\/)/ }, args => ({ path: args.path, namespace: 'mock-i18n' }))
          b.onLoad({ filter: /.*/, namespace: 'mock-i18n' }, () => ({
            contents: 'export const getT = () => (k) => k; export const useT = () => (k) => k; export const hasTranslation = () => false; export const useI18nStore = { getState: () => ({ locale: "zh-CN" }) };',
            loader: 'js',
          }))
          b.onResolve({ filter: /\/network\/apiClient$/ }, args => ({ path: args.path, namespace: 'mock-api' }))
          b.onLoad({ filter: /.*/, namespace: 'mock-api' }, () => ({
            contents: `
              let releaseRefresh;
              export const refreshBarrier = new Promise(r => { releaseRefresh = r; });
              globalThis.__r31ReleaseCheckinRefresh = () => releaseRefresh();
              export const fetchCheckinStatus = async () => {
                await refreshBarrier;
                return {
                  canClaimToday: true,
                  todayDate: '2026-12-10',
                  dayIndex: 20800,
                  streakDays: 3,
                  totalDays: 10,
                  lastRewardMerit: 80,
                  todayRewardMerit: null,
                  todayFortuneTier: null,
                  weekFortuneTier: 'good',
                  weekDays: 2,
                  weekMerit: 160,
                  weekDaysMask: 3,
                  monthDays: 5,
                  monthMerit: 400,
                  nextResetUnixSeconds: 1796918400,
                };
              };
              export const claimDailyCheckin = async () => ({
                claimed: true,
                rewardMerit: 188,
                export_dummy: 0, rewardItemId: 'item.gongde-bound',
                status: {
                  canClaimToday: false,
                  todayDate: '2026-12-10',
                  dayIndex: 20800,
                  streakDays: 4,
                  totalDays: 11,
                  lastRewardMerit: 188,
                  todayRewardMerit: 188,
                  todayFortuneTier: 'great',
                  weekFortuneTier: 'good',
                  weekDays: 3,
                  weekMerit: 348,
                  weekDaysMask: 7,
                  monthDays: 6,
                  monthMerit: 588,
                  nextResetUnixSeconds: 1796918400,
                },
              }); export const requestJson = async () => ({}); export const fetchMailList = async () => ({ mails: [], summary: { unreadCount: 0, claimableCount: 0 } }); export const fetchMailDetail = async () => ({}); export const claimMailAttachments = async () => ({}); export const claimAllMailAttachments = async () => ({}); export const deleteMail = async () => ({}); export const deleteReadMails = async () => ({});
              export const resolveApiErrorMessage = (_err, _map, fallback) => fallback;
            `,
            loader: 'js',
          }))
        },
      },
    ],
  }),
])

const { useMailStore } = await import(pathToFileURL(mailOut).href)
const { useCheckinStore } = await import(pathToFileURL(checkinOut).href)

test.after(async () => {
  await Promise.all([
    rm(mailOut, { force: true }),
    rm(checkinOut, { force: true }),
  ])
})

test('GA-FIX-20261210-10: useMailStore 读完最后一封未读信件时 unreadCount 准确归零且 reset 隔离在途 claim', async () => {
  const store = useMailStore.getState()
  store.reset()
  await store.refreshList()
  assert.equal(useMailStore.getState().summary.unreadCount, 1)

  // 即便响应 summary.unreadCount 因并发滞后返回 >0，本地已全部已读时必须收敛为 0（修复 0 || unreadCount 假值回退）
  await store.selectMail('p:only')
  assert.equal(useMailStore.getState().summary.unreadCount, 0)

  // reset 后迟到的 claimMail 不得把已清空状态污染回写
  const claimPromise = useMailStore.getState().claimMail('p:only')
  useMailStore.getState().reset()
  await claimPromise
  assert.equal(useMailStore.getState().mails.length, 0)
  assert.equal(useMailStore.getState().summary.claimableCount, 0)
})

test('GA-FIX-20261210-10: useCheckinStore 在途旧 refreshStatus 不得覆盖已完成 claim 的新签到状态', async () => {
  useCheckinStore.getState().reset()
  const staleRefresh = useCheckinStore.getState().refreshStatus()
  const claimRes = await useCheckinStore.getState().claim()
  assert.equal(claimRes?.rewardMerit, 188)
  assert.equal(useCheckinStore.getState().status?.canClaimToday, false)

  // 放行在 claim 之前发出的旧 refreshStatus，checkinMutationEpoch 必须拦截旧回包
  globalThis.__r31ReleaseCheckinRefresh()
  const staleOut = await staleRefresh
  assert.equal(staleOut, null)
  assert.equal(useCheckinStore.getState().status?.canClaimToday, false)
  assert.equal(useCheckinStore.getState().status?.todayRewardMerit, 188)
})
