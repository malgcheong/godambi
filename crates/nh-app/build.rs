// Windows 에서 assets/app.ico 를 godambi-app.exe 에 1번 아이콘 리소스로 넣는다.
// 다른 OS 에서는 embed-resource 가 아무것도 하지 않는다.
fn main() {
    println!("cargo:rerun-if-changed=app.rc");
    println!("cargo:rerun-if-changed=../../assets/app.ico");
    embed_resource::compile("app.rc", embed_resource::NONE)
        .manifest_optional()
        .expect("app.rc 를 리소스로 넣지 못했어요");
}
