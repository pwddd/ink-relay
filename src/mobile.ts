import { Plugin } from 'obsidian'
import { registerHub } from './companion'
export default class Mobile extends Plugin {
  config = { hubUrl: '', hubKey: '' }
  async onload() {
    this.config = { ...this.config, ...(await this.loadData()) }
    registerHub(this)
  }
}
