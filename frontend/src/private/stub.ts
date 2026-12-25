/**
 * 开源默认实现：无标签页互斥守卫、无浏览器指纹采集、无模块声明。
 * 完整保留 4005~4008 与 4010 会话准入/单设备切号关闭码提示映射——开源前端收到
 * 顶号、同设备切号、设备校验失败或专用客户端要求时据此停止自动重连并展示对应原因。
 */
import type { ComponentType } from 'react'
import type { PrivateClientModuleContract, PrivateModuleState } from './contract'

const NullBlockedPage: ComponentType = () => null

const api: PrivateClientModuleContract = {
  sessionNotices: undefined,
  SessionNoticeModal: NullBlockedPage,
  AccountPolicyEditor: () => null,
  accountPolicyFields: () => ({}),
  isPolicyLimitModule: () => false,
  ANTI_MULTI_CLOSE_NOTICE_KEYS: {
    4005: 'common.net.kickedByOther',
    4006: 'common.net.deviceQuotaExceeded',
    4007: 'common.net.deviceCheckFailed',
    4008: 'common.net.duplicateSession',
    4010: 'common.net.dedicatedClientRequired',
  } as Readonly<Record<number, string>>,
  applyAntiMultiOpenConfig(_config: { tabGuardEnabled?: boolean } | null | undefined): void {
    // 开源构建没有标签页互斥守卫可配置。
  },
  installAntiMultiOpen(): void {
    // 开源构建无守卫可安装。
  },
  disposeAntiMultiOpen(): void {
    // 开源构建无守卫可释放。
  },
  isTabBlocked(): boolean {
    return false
  },
  registerBlockedTeardown(_teardown: () => void): void {
    // 开源构建不存在阻断态，无需登记拆除动作。
  },
  getModuleDeclaration(): string | null {
    return null
  },
  getBrowserFingerprint(): Promise<string | null> {
    return Promise.resolve(null)
  },
  useAntiMultiOpenStore<T>(selector: (state: PrivateModuleState) => T): T {
    return selector({ tabBlocked: false, tabGuardEnabled: false })
  },
  MultiTabBlockedPage: NullBlockedPage,
}

export const sessionNotices = api.sessionNotices
export const SessionNoticeModal = api.SessionNoticeModal
export const AccountPolicyEditor = api.AccountPolicyEditor
export const accountPolicyFields = api.accountPolicyFields
export const isPolicyLimitModule = api.isPolicyLimitModule

export const ANTI_MULTI_CLOSE_NOTICE_KEYS = api.ANTI_MULTI_CLOSE_NOTICE_KEYS
export const applyAntiMultiOpenConfig = api.applyAntiMultiOpenConfig
export const installAntiMultiOpen = api.installAntiMultiOpen
export const disposeAntiMultiOpen = api.disposeAntiMultiOpen
export const isTabBlocked = api.isTabBlocked
export const registerBlockedTeardown = api.registerBlockedTeardown
export const getModuleDeclaration = api.getModuleDeclaration
export const getBrowserFingerprint = api.getBrowserFingerprint
export const useAntiMultiOpenStore = api.useAntiMultiOpenStore
export const MultiTabBlockedPage = api.MultiTabBlockedPage
