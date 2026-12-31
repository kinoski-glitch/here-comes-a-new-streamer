// このツールの名前。Streamlabs・OBS のシーンとソースの名前は、名前が決まる前から使っている人のものを変えない
export const APP = '配信者現る！';
export const OLD_BASE = '配信ハブ';

// かんたん配信のシーン。このツールの中だけのものなので、だれでも同じ
export const STUDIO_SCENES = { sceneMain: '配信者現る', sceneAfk: '配信者現る 離席中' };

// 「ビデオ」の中の録画のフォルダと、編集した動画のフォルダ。こちらは、だれでも同じ
export const RECORD_FOLDER = '配信者現る';
export const EDIT_FOLDER = `${RECORD_FOLDER}の編集`;
export const OLD_EDIT_FOLDER = `${OLD_BASE}の編集`;

export let SCENE_NAME = '配信者現る';
export let AFK_SCENE_NAME = `${SCENE_NAME} 離席中`;
export let TRIAL_NAME = `${SCENE_NAME} 試し`;

// 起動のときに1度だけ呼ぶ(設定の broadcast.sceneBase)
export function setBase(base) {
  SCENE_NAME = base;
  AFK_SCENE_NAME = `${base} 離席中`;
  TRIAL_NAME = `${base} 試し`;
}
