// Preserve selections outside the current view. IDs need not be consecutive or chronological.
export function selectionRange(rows:readonly {id:number}[],selected:ReadonlySet<number>){
    const next=new Set(selected);
    const first=rows.findIndex(row=>selected.has(row.id));
    if(first<0)return next;
    let last=rows.length-1;
    while(!selected.has(rows[last].id))last--;
    for(let i=first;i<=last;i++)next.add(rows[i].id);
    return next;
}
