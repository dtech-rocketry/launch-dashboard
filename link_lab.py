"""Loopback-only telemetry fixture. Never sends anything to hardware."""
import argparse
import csv
import socket
import time


def lines(rows, drop):
    for i, row in enumerate(rows):
        if drop and (i+1) % drop == 0:
            continue
        if i % 25 == 0:
            yield "$V,gs-2,fc-2,SIM"
            yield f"{int(row['flight_state'])},4100,5000,90,0,0,0,{int(float(row['uptime_s']))},0,20,1012,0,0,0,0,0,0,5100,1,1,1,1,0,0,0,0,0,-70,8"
        fields = [round(float(row["uptime_s"])*1000),int(row["flight_state"]),
                  row["alt_m"],row.get("peak_m") or 0,row.get("accel_g") or 0,
                  *[row.get(k+"_deg") or 0 for k in ("roll","pitch","yaw")],
                  -70,8,81,i%65536]
        yield "$F2," + ",".join(map(str,fields))


def serve(path, port, drop, pause, disconnect):
    with open(path,encoding="utf-8-sig",newline="") as f:
        rows = list(csv.DictReader(f))
    with socket.socket() as server:
        server.bind(("127.0.0.1",port))
        server.listen(1)
        print(f"Waiting for dashboard.py --gs-host 127.0.0.1 --gs-port {port}",flush=True)
        client,_ = server.accept()
        try:
            previous = None
            count = 0
            for line in lines(rows,drop):
                if line.startswith("$F2"):
                    ms = int(line.split(",")[1])
                    if previous is not None:
                        time.sleep(max(0,min(5,(ms-previous)/1000)))
                    previous = ms
                    count += 1
                    if count == pause:
                        time.sleep(4)
                    if count == disconnect:
                        client.close()
                        client,_ = server.accept()
                client.sendall((line+"\n").encode("ascii"))
        finally:
            client.close()


if __name__ == "__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("path")
    parser.add_argument("--port",type=int,default=5505)
    parser.add_argument("--drop",type=int,default=0,help="skip every Nth sample")
    parser.add_argument("--pause",type=int,default=0,help="pause four seconds before sample N")
    parser.add_argument("--disconnect",type=int,default=0,help="force a reconnect before sample N")
    serve(**vars(parser.parse_args()))
