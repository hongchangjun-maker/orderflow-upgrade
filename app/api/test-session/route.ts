import {openTestSession,testSheetPath,produceSheetPath} from '../../modules/live/test-access';
import {failure} from '../../modules/live/router';
export async function POST(request:Request){
  try{
    const session=await openTestSession(request);
    const headers=new Headers({'Cache-Control':'no-store'});
    if(session.cookie)headers.append('Set-Cookie',session.cookie);
    const url = new URL(request.url);
    const entry = url.searchParams.get("entry");
    const next = entry === "order-sheet" ? await testSheetPath(session.shop, url.origin)
      : entry === "produce" ? await produceSheetPath(session.shop) : "/replica/orders";
    return Response.json({next},{headers});
  }catch(error){return failure(error);}
}
