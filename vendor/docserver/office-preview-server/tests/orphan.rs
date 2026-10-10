use office_preview_server::server::{build_router, AppState};
use office_preview_server::session;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

async fn spawn(state: Arc<AppState>) -> (String, std::net::SocketAddr) {
    let app = build_router(state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (format!("http://{addr}"), addr)
}

/// 上传进行中收到 DELETE 时，既不能再造出孤儿会话，也不能把临时/产物文件留在盘上。
#[tokio::test]
async fn delete_during_upload_leaves_no_temp_or_doc_file() {
    let state = Arc::new(AppState::new("t".into()));
    let (base, addr) = spawn(state.clone()).await;
    let id = "orphanid1";
    let temp = session::temp_path(id);
    let doc = session::doc_path(id);
    let _ = std::fs::remove_file(&temp);
    let _ = std::fs::remove_file(&doc);

    // 手写一个 chunked 上传：先发一块，让 server 落盘并在读下一块之前停住。
    let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
    let head = format!(
        "POST /p/{id}?t=t HTTP/1.1\r\nHost: 127.0.0.1\r\nTransfer-Encoding: chunked\r\nx-filename: a.bin\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(head.as_bytes()).await.unwrap();
    let chunk = vec![b'x'; 4096];
    stream
        .write_all(format!("{:x}\r\n", chunk.len()).as_bytes())
        .await
        .unwrap();
    stream.write_all(&chunk).await.unwrap();
    stream.write_all(b"\r\n").await.unwrap();
    stream.flush().await.unwrap();

    let mut created = false;
    for _ in 0..100 {
        if temp.exists() {
            created = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(created, "上传应先落临时文件，再被 DELETE 打断");

    let res = reqwest::Client::new()
        .delete(format!("{base}/p/{id}?t=t"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 200);

    // 结束上传：server 必须丢弃它，不写产物。
    stream.write_all(b"0\r\n\r\n").await.unwrap();
    let mut response = Vec::new();
    let _ = stream.read_to_end(&mut response).await;

    for _ in 0..100 {
        if !temp.exists() && !doc.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(
        !temp.exists(),
        "DELETE 之后不能残留临时文件：{}",
        temp.display()
    );
    assert!(!doc.exists(), "DELETE 之后不能残留产物文件：{}", doc.display());
    assert!(
        state.sessions.get(id).is_none(),
        "被删除的会话不能被上传重新造出来"
    );
}
