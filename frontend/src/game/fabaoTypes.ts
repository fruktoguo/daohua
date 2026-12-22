export interface FabaoConfig {
  fabaoItemId: string
  fabaoEnhancementLevel: number
  jindanThreshold: number
  fabaoThreshold: number
  fabaoEnabled: boolean
}

export interface FabaoResources {
  fabaoItemId: string
  fabaoEnhancementLevel: number
  jindanMana: number
  maxJindanMana: number
  fabaoMana: number
  maxFabaoMana: number
}

export type FabaoState = FabaoResources & FabaoConfig
