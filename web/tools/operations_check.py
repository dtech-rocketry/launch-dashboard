import sys,threading,tempfile,time
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[2]))
import dashboard as d
from test_pad_radio import FULL
from playwright.sync_api import sync_playwright
with tempfile.TemporaryDirectory() as tmp,sync_playwright() as playwright:
    hub=d.Hub()
    hub.archive=d.Archive(Path(tmp))
    hub.publish_status('gs','connected','test')
    for state in [1,2,4,5]:
        hub.publish(dict(d.parse_telemetry_line(FULL),flight_state=state,uptime_s=state,alt_m=state*5))
    stop=threading.Event()
    with d.ThreadingHTTPServer(('127.0.0.1',0),d.make_handler(hub,stop)) as srv:
        threading.Thread(target=srv.serve_forever,daemon=True).start()
        b=playwright.chromium.launch(channel='msedge',args=['--enable-unsafe-swiftshader'])
        try:
            page=b.new_page()
            page.set_default_timeout(6000)
            page.goto('http://127.0.0.1:'+str(srv.server_port))
            page.get_by_label('Center view').wait_for()
            for _ in range(100):
                if hub.client_count():
                    break
                time.sleep(.02)
            assert hub.client_count()
            feed=d.GroundFeed()
            feed.parse('$V,gs-2,fc-2,LIVE')
            feed.parse(FULL)
            for n in range(20):
                hub.publish(feed.parse(f'$F2,{1000+n*20},0,0,0,0,0,0,0,-72,8,51,{n}'))
                time.sleep(.02)
            center=page.get_by_label('Center view')
            center.select_option('Preflight')
            page.get_by_text('fc-2 · gs-2 · Fast v2').wait_for()
            assert '16 / 16 observed' in page.locator('.analysis').first.inner_text(), page.locator('.analysis').first.inner_text()
            page.get_by_title('Session tools').click()
            page.get_by_text('Flight history').click()
            page.get_by_role('button',name='Replay',exact=True).click()
            page.get_by_text('Return to feed').wait_for()
            page.get_by_label('Review frame').press('End')
            center.select_option('Landing map')
            page.locator('svg.map').wait_for()
            page.on('dialog',lambda dialog:dialog.accept('-122.01,36.99,-121.99,37.01'))
            page.locator('.mapbar input').set_input_files(dict(name="test.png",mimeType="image/png",buffer=page.screenshot()))
            page.locator('svg.map image').wait_for()
            page.get_by_text('Remove imagery').click()
            print('Archive replay, firmware generations and local imagery passed')
        finally:
            stop.set()
            b.close()
            srv.shutdown()
            hub.close()
