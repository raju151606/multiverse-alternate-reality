import {readFile,writeFile} from 'node:fs/promises';

const here=new URL('./',import.meta.url);
const read=name=>readFile(new URL(name,here),'utf8');
const [shell,style,world,map,art,game]=await Promise.all(['shell.html','style.css','world.mjs','map.mjs','art.mjs','play.mjs'].map(read));
const bundled=[world,map,art,game].map(source=>source
  .replace(/^import[^\n]+\n/gm,'')
  .replace(/^export /gm,'')
).join('\n');
await writeFile(new URL('../Multiverse.html',here),shell.replace('/* GAME_STYLES */',()=>style).replace('/* GAME_CODE */',()=>'(function(){\n"use strict";\n'+bundled+'\n})();'));
