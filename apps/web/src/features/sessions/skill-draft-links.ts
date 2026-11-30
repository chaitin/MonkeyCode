// 仅记录草稿的会话入口；文件正文和读取权限始终归执行设备管理。
export interface DraftLink {session:string; name:string; dir:string}
const key=(scope:string)=>'skill-draft-links.v1.'+scope
export function readDraftLinks(scope:string):DraftLink[]{try{const v:unknown=JSON.parse(localStorage.getItem(key(scope))||'[]');return Array.isArray(v)?v.filter(x=>x&&typeof x.session==='string'&&typeof x.name==='string'&&typeof x.dir==='string').slice(0,40):[]}catch{return []}}
export function syncDraftLinks(scope:string,session:string,links:DraftLink[],removed:string[]){if(!scope||(!links.length&&!removed.length))return;try{const old=readDraftLinks(scope);const next=[...old.filter(x=>x.session!==session||(!removed.includes(x.dir)&&!links.some(l=>l.dir===x.dir))),...links].slice(-40);if(JSON.stringify(old)!==JSON.stringify(next)){localStorage.setItem(key(scope),JSON.stringify(next));window.dispatchEvent(new Event('skill-draft-links'))}}catch{/* 禁用存储时仍可从会话访问草稿。 */}}
