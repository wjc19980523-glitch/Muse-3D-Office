import {readFileSync,lstatSync} from 'node:fs';
import {join} from 'node:path';

export function site(value) {
  if (typeof value !== 'string' || value.length>253 ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value)) {
    throw Error('请填写独立域名，例如 office.example.com，不含协议、端口或路径。');
  }
  return 'https://'+value+'/';
}

export function readTarget(root) {
  const file=join(root,'target.json');
  const st=lstatSync(file);
  if (!st.isFile()||st.nlink!==1||st.size>1024) throw Error('本机站点配置无效');
  const cfg=JSON.parse(readFileSync(file,'utf8'));
  if (Object.keys(cfg).sort().join()!=='secret,url'||typeof cfg.secret!=='string'||
      !/^[\w-]{43}$/.test(cfg.secret)||site(new URL(cfg.url).hostname)!==cfg.url) throw Error('本机站点配置无效');
  return cfg;
}
