import {closeSync,constants,fstatSync,lstatSync,openSync,readFileSync,realpathSync} from 'node:fs';
import {dirname,isAbsolute,resolve} from 'node:path';

const unsafe=()=>{throw Error('STUDIO_PRIVATE_STORAGE_REQUIRED');};

function checkOwner(stat,mode){
  if(typeof process.geteuid!=='function'||stat.uid!==process.geteuid()||(stat.mode&0o7777)!==mode)unsafe();
}

function privateParent(path){
  if(!isAbsolute(path)||resolve(path)!==path)unsafe();
  const directory=dirname(path);
  const stat=lstatSync(directory);
  if(!stat.isDirectory()||realpathSync(directory)!==directory)unsafe();
  checkOwner(stat,0o700);
}

function privateFile(stat){
  if(!stat.isFile()||stat.nlink!==1)unsafe();
  checkOwner(stat,0o600);
}

export function checkStudioFile(path){
  privateParent(path);
  const stat=lstatSync(path);
  privateFile(stat);
  return stat;
}

// Check before reading and on the opened descriptor. Never repair permissions
// in place or follow a replacement link supplied after the initial check.
export function readPrivateStudioFile(path){
  const before=checkStudioFile(path);
  if(!Number.isInteger(constants.O_NOFOLLOW)||!Number.isInteger(constants.O_NONBLOCK))unsafe();
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const opened=fstatSync(fd);
    privateFile(opened);
    if(opened.dev!==before.dev||opened.ino!==before.ino)unsafe();
    return readFileSync(fd,'utf8');
  }finally{closeSync(fd);}
}

export function checkStudioDatabase(filename,{create=false}={}){
  privateParent(filename);
  const file=lstatSync(filename,{throwIfNoEntry:false});
  if(file)privateFile(file);
  else if(!create)unsafe();
  for(const suffix of ['-wal','-shm','-journal']){
    const sidecar=lstatSync(filename+suffix,{throwIfNoEntry:false});
    if(sidecar){
      if(!file)unsafe();
      privateFile(sidecar);
    }
  }
  // SQLite inherits the database mode for new WAL and SHM files.
  if(!file){
    const fd=openSync(filename,'wx',0o600);
    try{privateFile(fstatSync(fd));}finally{closeSync(fd);}
  }
}
