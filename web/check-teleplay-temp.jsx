import React from 'react'
import {createRoot} from 'react-dom/client'
import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
import {useAppStore} from './src/lib/store'
import {api} from './src/lib/api'
import {renderAppearance,useAppearance,updateAppearance} from './src/lib/appearance'
import {PackViewer,CreatePackModal} from './src/components/PackModal'
import DrawerChat from './src/components/DrawerChat'
import MediaPlayer from './src/components/MediaPlayer'
import ChatAppearance from './src/components/ChatAppearance'
import Toasts from './src/components/Toasts'
import GlobalContextMenu from './src/components/GlobalContextMenu'
import './src/index.css'
import './src/player-layout.css'
import './src/notionyar/notionyar.css'
const params=new URLSearchParams(location.search)
const theme=params.has('light')?'light':'dark'
localStorage.setItem('komod-mini-player-default','bar')
updateAppearance({mode:theme,palette:'pulse',chatPaper:theme==='light'?'day':'night',chatColor:'#3b82f6'})
renderAppearance(useAppearance.getState().prefs,'files',true)
const src=URL.createObjectURL(await (await fetch('/qa-motion.mp4')).blob())
const base={user_id:1,stream_url:src,file_size:1024,created_at:new Date().toISOString(),updated_at:new Date().toISOString(),tags:[]}
const files=['audio','video','document'].map((file_type,i)=>({...base,width:16,height:9,id:i+1,file_type,file_name:['پادکست سفر به شمال ایران.mp3','غروب کنار زاینده‌رود.mp4','راهنمای سفر.pdf'][i],description:['فصل اول، در مسیر دریا','از پل خواجو تا سی‌وسه‌پل با دوچرخه','برنامهٔ سفر و فهرست وسایل'][i],thumbnail_url:'/komod-192.png',duration:i===2?null:120}))
const box={id:7,name:'یادگاری سفر',created_at:new Date().toISOString(),item_count:3,parent_folder_id:1,items:files.map((file,id)=>({id,file}))}
localStorage.setItem('access_token','test')
api.get=async url=>({data:url==='/packs'?[box]:url==='/packs/7'?box:url.endsWith('audio-info')?{artist:'آزمون',lyrics:'سطر اول\nسطر دوم'}:url==='/stt/jobs'?[]:url==='/folders/tree'?[]:url==='/files'?{files,total:3,per_page:100,page:1}:{}})
const folder={id:1,name:'سفرنامه‌های من',description:'عکس‌ها و خاطرات سفر',user_id:1}
function Demo(){
 const [open,setOpen]=React.useState(false)
 if(params.has('create'))return <CreatePackModal fileIds={[1]} packs={[]} parentFolderId={1} onClose={()=>{}}/>
 const menu=useAppStore(s=>s.activeContextMenu)
 if(params.has('settings'))return <div className="p-4 text-dark-100"><ChatAppearance/></div>
 return <>{!params.has('bar')&&<DrawerChat onOpenPack={()=>setOpen(true)} suspended={open} folder={folder} close={()=>{}}/>}{open&&<PackViewer packId={7} onClose={()=>setOpen(false)} onOpenFile={()=>{}}/>}<MediaPlayer/>{menu&&<GlobalContextMenu activeContextMenu={menu}/>}<Toasts/></>
}
window.notice=()=>useAppStore.getState().addToast('تغییرات کشو ذخیره شد.')
if(params.has('bar')){useAppStore.getState().startQueue(files.slice(0,2));useAppStore.getState().setPlayerMinimized(true)}
createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient()}><Demo/></QueryClientProvider>)
