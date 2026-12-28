import React from 'react'
import {createRoot} from 'react-dom/client'
import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
import {useAppStore} from './src/lib/store'
import {api} from './src/lib/api'
import {renderAppearance,useAppearance,updateAppearance} from './src/lib/appearance'
import MediaPlayer from './src/components/MediaPlayer'
import BotInbox from './src/components/BotInbox'
import Delivery from './src/components/DeliverySettingsPanel'
import Add from './src/components/AddToPlaylistDialog'
import './src/index.css'
import './src/player-layout.css'
import './src/components/settings.css'
import './src/notionyar/notionyar.css'
let name=location.search.slice(1)
updateAppearance({mode:'dark',palette:'pulse'})
renderAppearance(useAppearance.getState().prefs,'files',true)
const wav=new Uint8Array(240044)
const head=new DataView(wav.buffer)
for(const [pos,chars] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']])wav.set(new TextEncoder().encode(chars),pos)
for(const [pos,n] of [[4,240036],[16,16],[20,65537],[24,8000],[28,16000],[32,1048578],[40,240000]])head.setUint32(pos,n,true)
const src=URL.createObjectURL(new Blob([wav],{type:'audio/wav'}))
const items=[1,2].map(id=>({id,user_id:1,file_type:'audio',file_name:'Ali-Montazeri-Havaye-Eshgh-128.mp3',description:'نسخهٔ آزمایشی',file_size:2500000,folder_id:8,tags:[],stream_url:src,duration:150}))
const monitors=[1,2].map(id=>({id,source_type:'telegram',source_url:'@sample',name:id===1?'خبرهای روز':'فناوری و رسانه',actions:{},filters:{},interval_minutes:60,enabled:id===1,last_error:id===2?'دسترسی به کانال برقرار نشد.':null}))
const playlists=['در مسیر','موسیقی برای مطالعه','آرامش'].map((name,id)=>({name,id,item_count:12,cover_urls:[]}))
api.get=async url=>({data:url==='/accounts/bot-inbox'?{items,destination:'موسیقی',per_type:{},folders:[{id:8,name:'موسیقی'}]}:url==='/delivery/monitors'?monitors:url==='/playlists'?playlists:url.includes('audio-info')?{artist:'علی منتظری',lyrics:'متن آزمایشی'}:[]})
api.post=api.patch=api.put=async()=>({data:{}})
localStorage.setItem('access_token','demo')
if(name==='player')useAppStore.getState().startQueue(items)
if(name==='picker')useAppStore.getState().setPlaylistFile(items[0])
createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient()}><div className="settings-page p-4 text-dark-100">{name==='monitor'?<Delivery section="monitors"/>:name==='player'?<MediaPlayer/>:name==='picker'?<Add/>:<BotInbox close={()=>{}}/>}</div></QueryClientProvider>)
