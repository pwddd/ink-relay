import { registerGuide } from './guide'
import { Plugin } from 'obsidian'
import { registerHub, WorkspaceHub } from './companion'
export default class Mobile extends Plugin {
  config = { hubUrl: '', hubKey: '' }
  async onload() {
    const saved = await this.loadData()
    this.config = { ...this.config, ...saved }
    registerHub(this)
    registerGuide(
      this,
      saved == null,
      true,
      () => 'zh',
      () => new WorkspaceHub(this).open(),
    )
  }
}
