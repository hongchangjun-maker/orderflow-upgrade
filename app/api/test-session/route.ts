import {openTestSession,testSheetPath} from '../../modules/live/test-access';
import {failure} from '../../modules/live/router';
export async function POST(request:Request){
  try{
    const session=await openTestSession(request);
    const headers=new Headers({'Cache-Control':'no-store'});
    if(session.cookie)headers.append('Set-Cookie',session.cookie);
    const next=new URL(request.url).searchParams.get('entry')==='order-sheet'
      ? await testSheetPath(session.shop)
      : '/replica/orders';
    return Response.json({next},{headers});
  }catch(error){return failure(error);}
}
