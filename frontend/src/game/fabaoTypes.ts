export interface FabaoConfig {
  fabaoItemId: string
  jindanThreshold: number
  fabaoThreshold: number
  fabaoEnabled: boolean
}

export interface FabaoResources {
  fabaoItemId: string
  jindanMana: number
  maxJindanMana: number
  fabaoMana: number
  maxFabaoMana: number
}

export type FabaoState = FabaoResources & FabaoConfig
